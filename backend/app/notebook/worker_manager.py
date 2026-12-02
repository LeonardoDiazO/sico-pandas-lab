"""Lifecycle owner for all per-session, in-memory state: execution workers,
pending Excel uploads awaiting cleanup confirmation, and NL-assistant usage
counts (Story 6.2).

This is the ONLY place that creates, reuses, times-out and kills workers, and
the only place that tracks the other two. Routes never touch worker
processes directly. Keeping every session-keyed concern behind one lock and
one TTL-reap sweep (`_reap_idle`) keeps the concurrency reasoning in a
single, testable spot, rather than one lock per concern.

Concurrency note: the manager lives in-process, so a session is bound to the
process that created it. Under Gunicorn the service must therefore run with a
single worker process (and multiple threads for concurrency) — see the
backend Dockerfile CMD. For the MVP's 2-3 users this is more than enough.
"""
import datetime
import multiprocessing as mp
import queue
import threading
import time

from app.notebook.worker import worker_loop

# Defaults; overridable from app config / environment.
DEFAULT_EXEC_TIMEOUT_SECONDS = 15
DEFAULT_MEM_BYTES = 512 * 1024 * 1024  # 512 MB
DEFAULT_CPU_SECONDS = 20
IDLE_TTL_SECONDS = 30 * 60  # reap sessions idle for 30 minutes
DEFAULT_ASSISTANT_MAX_REQUESTS = 20  # NL assistant requests per session (Story 6.2, NFR11)
# Global (all sessions together) assistant requests per calendar day: with
# server-issued sessions a user can still open new sessions to get a fresh
# per-session budget, so cost control needs a ceiling that doesn't reset.
DEFAULT_ASSISTANT_MAX_REQUESTS_PER_DAY = 200
# Live execution workers at once. Each one is a full Python process with
# pandas/matplotlib loaded (~150-250 MB), so the container's memory - not the
# number of users - is the real limit. Past it, new sessions get a 503
# instead of the whole service being OOM-killed.
DEFAULT_MAX_SESSIONS = 8


class CapacityError(RuntimeError):
    """No room for one more execution worker (MAX_SESSIONS reached)."""


class WorkerHandle:
    def __init__(self, ctx, mem_bytes, cpu_seconds):
        self.input_q = ctx.Queue()
        self.output_q = ctx.Queue()
        self.process = ctx.Process(
            target=worker_loop,
            args=(self.input_q, self.output_q, mem_bytes, cpu_seconds),
            daemon=True,
        )
        self.process.start()
        self.last_used = time.time()
        self.lock = threading.Lock()

    def is_alive(self):
        return self.process.is_alive()

    def send(self, message, timeout):
        """Send a message and wait for ITS reply.

        Every request carries a sequence number the worker echoes back
        (`__reply_to`). A reply that arrives after its request already timed
        out (e.g. a slow first `bind` while the machine is short on memory)
        used to stay in the queue, and from then on every request received
        the answer of the previous one - wrong cardinalities, $0 totals.
        Stale replies are now discarded. A reply without the field is the
        worker's start-up failure report and is accepted as the answer."""
        self.last_used = time.time()
        self._seq = getattr(self, "_seq", 0) + 1
        seq = self._seq
        self.input_q.put({**message, "__id": seq})
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("La ejecución superó el límite de tiempo permitido.")
            try:
                reply = self.output_q.get(timeout=remaining)
            except queue.Empty:
                raise TimeoutError("La ejecución superó el límite de tiempo permitido.")
            if not isinstance(reply, dict):
                return reply
            reply_to = reply.pop("__reply_to", None)
            if reply_to is None or reply_to == seq:
                return reply
            # Stale answer to an earlier, timed-out request: drop it.

    def terminate(self):
        try:
            self.input_q.put(None)
        except Exception:
            pass
        if self.process.is_alive():
            self.process.terminate()
        try:
            self.process.join(timeout=3)
        except Exception:
            pass


class WorkerManager:
    def __init__(
        self,
        exec_timeout=DEFAULT_EXEC_TIMEOUT_SECONDS,
        mem_bytes=DEFAULT_MEM_BYTES,
        cpu_seconds=DEFAULT_CPU_SECONDS,
        idle_ttl=IDLE_TTL_SECONDS,
        assistant_max_requests=DEFAULT_ASSISTANT_MAX_REQUESTS,
        assistant_max_requests_per_day=DEFAULT_ASSISTANT_MAX_REQUESTS_PER_DAY,
        max_sessions=DEFAULT_MAX_SESSIONS,
        today=None,
    ):
        # "spawn" behaves the same on Windows and Linux, avoiding fork pitfalls
        # with matplotlib / threads inside the Flask process.
        self._ctx = mp.get_context("spawn")
        self._workers = {}
        self._pending_uploads = {}
        self._assistant_usage = {}  # session_id -> (count, last_used) - Story 6.2
        # session_id -> (variable, columns, last_used) - the excel_profiler
        # column profile (name/type) of whatever DataFrame this session last
        # successfully bound, so the guided module can generate example code
        # against the learner's own columns instead of a fixed synthetic
        # table. Deliberately separate from _pending_uploads (that one holds
        # an unconfirmed upload awaiting cleanup, not a bound DataFrame).
        self._session_profiles = {}
        # session_id -> (variable, [(sheet_name, profile), ...], last_used):
        # a multi-sheet workbook waiting for the user to pick which sheets to
        # stack. Kept (not popped) after a selection so the user can change
        # it (e.g. drop a sheet whose columns don't match) until another
        # upload, a restart or the TTL.
        self._pending_workbooks = {}
        # session_id -> (variable, style dict, last_used): format captured
        # from the uploaded file, for the Excel export.
        self._session_styles = {}
        self._lock = threading.Lock()
        self.exec_timeout = exec_timeout
        self.mem_bytes = mem_bytes
        self.cpu_seconds = cpu_seconds
        self.idle_ttl = idle_ttl
        self.assistant_max_requests = assistant_max_requests
        self.assistant_max_requests_per_day = assistant_max_requests_per_day
        self.max_sessions = max_sessions
        # Injectable clock for the daily global assistant ceiling (tests).
        self._today = today or datetime.date.today
        self._global_usage = (self._today(), 0)  # (day, requests that day)

    def _reap_idle(self):
        """Caller must hold self._lock. Sweeps workers, pending uploads, and
        assistant-usage counts -- a session that only ever stages an upload
        (never calls execute/bind) or only ever asks the assistant would
        otherwise never pass through this reap at all.
        """
        now = time.time()
        stale = [
            sid
            for sid, w in self._workers.items()
            if now - w.last_used > self.idle_ttl or not w.is_alive()
        ]
        for sid in stale:
            self._workers.pop(sid).terminate()

        # Unlike _workers above, these are plain (session_id -> tuple) dicts
        # with no extra teardown beyond a pop -- share the sweep.
        self._pop_stale(self._pending_uploads, now, last_active_at=lambda entry: entry[3])
        self._pop_stale(self._assistant_usage, now, last_active_at=lambda entry: entry[1])
        self._pop_stale(self._session_profiles, now, last_active_at=lambda entry: entry[3])
        self._pop_stale(self._pending_workbooks, now, last_active_at=lambda entry: entry[2])
        self._pop_stale(self._session_styles, now, last_active_at=lambda entry: entry[2])

    def _pop_stale(self, mapping, now, last_active_at):
        """Drop entries from `mapping` whose `last_active_at(entry)` predates
        `self.idle_ttl`. `mapping` is mutated in place."""
        stale_ids = [sid for sid, entry in mapping.items() if now - last_active_at(entry) > self.idle_ttl]
        for sid in stale_ids:
            mapping.pop(sid, None)

    def check_and_increment_assistant_usage(self, session_id):
        """Returns True and counts this request if the session is still
        under `assistant_max_requests`, False otherwise (Story 6.2, NFR11).

        Deliberately NOT reset by restart() -- resetting it there would let
        a user bypass the limit for free via the existing "Reiniciar sesión"
        button (Story 1.6), defeating the whole point of this limit. Only
        idle-TTL reaping clears it, matching genuine session abandonment.
        """
        with self._lock:
            self._reap_idle()
            day, global_count = self._current_global_usage()
            if global_count >= self.assistant_max_requests_per_day:
                return False
            count, _ = self._assistant_usage.get(session_id, (0, time.time()))
            if count >= self.assistant_max_requests:
                return False
            self._assistant_usage[session_id] = (count + 1, time.time())
            self._global_usage = (day, global_count + 1)
            return True

    def _current_global_usage(self):
        """Caller must hold self._lock. Resets the global counter when the
        calendar day changed since the last request."""
        day, count = self._global_usage
        today = self._today()
        if day != today:
            day, count = today, 0
            self._global_usage = (day, count)
        return day, count

    def release_assistant_usage(self, session_id):
        """Refund one unit of assistant quota for `session_id` - call this
        when a reserved request never actually reached the LLM (an
        InterpreterUnavailableError, not the user's fault: missing API key,
        provider outage, etc.), so our own unavailability doesn't
        permanently eat into a user's budget. A no-op if the session has no
        recorded usage yet.
        """
        with self._lock:
            entry = self._assistant_usage.get(session_id)
            if entry is None:
                return
            count, last_used = entry
            self._assistant_usage[session_id] = (max(0, count - 1), last_used)
            day, global_count = self._current_global_usage()
            self._global_usage = (day, max(0, global_count - 1))

    def _get_or_create(self, session_id):
        with self._lock:
            self._reap_idle()
            worker = self._workers.get(session_id)
            if worker is None or not worker.is_alive():
                if worker is not None:
                    worker.terminate()
                    self._workers.pop(session_id, None)
                if len(self._workers) >= self.max_sessions:
                    raise CapacityError("No hay cupo para una sesión nueva.")
                worker = WorkerHandle(self._ctx, self.mem_bytes, self.cpu_seconds)
                self._workers[session_id] = worker
            return worker

    def execute(self, session_id, code):
        worker = self._get_or_create(session_id)
        with worker.lock:  # serialise cells within one session
            try:
                return worker.send({"type": "exec", "code": code}, self.exec_timeout)
            except TimeoutError as exc:
                # A timed-out worker is in an unknown state: drop it so the next
                # cell starts fresh rather than reusing a poisoned process.
                self.restart(session_id)
                return {
                    "stdout": "",
                    "result_html": None,
                    "result_text": None,
                    "chart_svg": None,
                    "error": {
                        "type": "TimeoutError",
                        "message": str(exc),
                        "traceback": "",
                    },
                    "session_restarted": True,
                }

    def execute_challenge(self, session_id, code, challenge_id, context=None):
        """Run a guided-lesson challenge: execute the learner's code, then --
        only if it ran without error -- check it in-place against the same
        live namespace. Returns the normal cell-result fields plus a
        ``challenge`` field ({"passed", "message"} or None if not checked).

        ``context`` (optional) tells the checker which DataFrame/columns are
        "in play" for this attempt -- see app.guided.data_context.
        resolve_context(). None means "use the lesson's historic hardcoded
        synthetic table", same as before this parameter existed.
        """
        worker = self._get_or_create(session_id)
        with worker.lock:
            try:
                exec_result = worker.send({"type": "exec", "code": code}, self.exec_timeout)
            except TimeoutError as exc:
                self.restart(session_id)
                return {
                    "stdout": "",
                    "result_html": None,
                    "result_text": None,
                    "chart_svg": None,
                    "error": {"type": "TimeoutError", "message": str(exc), "traceback": ""},
                    "session_restarted": True,
                    "challenge": None,
                }

            if exec_result.get("error"):
                return {**exec_result, "challenge": None}

            try:
                challenge = worker.send(
                    {
                        "type": "check",
                        "challenge_id": challenge_id,
                        "context": context,
                        # Some challenges (05-graficas) require that the
                        # learner's code actually drew a chart; execute_code
                        # closes every figure after capturing it, so the
                        # checker can only learn that from this result.
                        "had_chart": bool(exec_result.get("chart_svg")),
                    },
                    self.exec_timeout,
                )
            except TimeoutError as exc:
                self.restart(session_id)
                challenge = {"passed": False, "message": f"Tiempo agotado al verificar ({exc})."}

            return {**exec_result, "challenge": challenge}

    def bind(self, session_id, name, value):
        worker = self._get_or_create(session_id)
        with worker.lock:
            return worker.send({"type": "bind", "name": name, "value": value}, self.exec_timeout)

    def run_and_collect(self, session_id, code, names):
        """Runs `code` and then reads (and deletes) the objects `names` from
        the session's namespace, both under ONE worker lock - so two
        concurrent requests (e.g. two Excel exports) can never read each
        other's objects, and nothing is left behind.

        Returns (exec_result, values) where values = {name: value} holds
        only the names that existed. The run itself behaves like execute()
        (a timeout restarts the worker and comes back as an error result).
        Reading the values gets a longer timeout (big DataFrames are
        pickled across processes); a TimeoutError there is raised without
        restarting the session."""
        worker = self._get_or_create(session_id)
        with worker.lock:
            try:
                result = worker.send({"type": "exec", "code": code}, self.exec_timeout)
            except TimeoutError as exc:
                self.restart(session_id)
                return (
                    {
                        "stdout": "",
                        "result_html": None,
                        "result_text": None,
                        "chart_svg": None,
                        "error": {"type": "TimeoutError", "message": str(exc), "traceback": ""},
                        "session_restarted": True,
                    },
                    {},
                )
            reply = worker.send(
                {"type": "get", "names": list(names), "delete": True},
                max(self.exec_timeout * 4, 60),
            )
        values = reply.get("values") if isinstance(reply, dict) else None
        if not isinstance(values, dict):
            raise RuntimeError("Respuesta inesperada del proceso de la sesión.")
        return result, values

    def remember_style(self, session_id, variable, style):
        """The visual format captured from the uploaded file (see
        app.data_access.excel_style) for the DataFrame bound as `variable` -
        used by the Excel export. None clears it."""
        with self._lock:
            self._reap_idle()
            if style:
                self._session_styles[session_id] = (variable, style, time.time())
            else:
                self._session_styles.pop(session_id, None)

    def get_style(self, session_id, variable=None):
        """The remembered style dict, or None (also None when it belongs to
        another variable)."""
        with self._lock:
            entry = self._session_styles.get(session_id)
            if entry is None:
                return None
            stored_variable, style, _ = entry
            self._session_styles[session_id] = (stored_variable, style, time.time())
        if variable is not None and variable != stored_variable:
            return None
        return style

    def remember_profile(self, session_id, variable, columns, rows=None):
        """Record the excel_profiler column profile (name/type) of the
        DataFrame just bound as `variable` in this session, so the guided
        module can later generate example code against the learner's own
        columns (see app.guided.data_context) instead of a fixed synthetic
        table. `columns` is the same [{"name", "type"}, ...] shape the
        upload-excel/confirm-excel-cleanup responses already return.
        `rows` (optional) is the row count, used only for the auto-analysis
        catalog's executive-summary panel (see analysis_catalog.py) -
        optional so a caller that doesn't have it handy yet doesn't break."""
        with self._lock:
            self._reap_idle()
            self._session_profiles[session_id] = (variable, columns, rows, time.time())

    def get_known_profile(self, session_id):
        """Returns {"variable": str, "columns": [...], "rows": int|None} for
        the last DataFrame this session bound via an Excel upload, or None if
        it never did (or the record aged out). Never raises -- callers must
        treat None as "fall back to the static/synthetic example"."""
        with self._lock:
            entry = self._session_profiles.get(session_id)
        if entry is None:
            return None
        variable, columns, rows, _last_used = entry
        return {"variable": variable, "columns": columns, "rows": rows}

    def stage_pending_upload(self, session_id, variable, df, profile):
        """Hold an uploaded DataFrame until the user confirms the proposed
        cleanup (Story 4.2) instead of binding it right away. Uploading again
        before confirming simply replaces whatever was pending.

        `profile` is the raw dict from excel_profiler.profile_excel() (minus
        the "dataframe" entry is fine either way, callers don't rely on it
        being stripped) - kept alongside the DataFrame so confirm_excel_cleanup
        can hand the column-type profile back to the frontend too. Without
        this, Epic 5's "Gráfica sin código" panel has no column list to show
        for any Excel that went through the cleanup-confirmation flow.
        """
        with self._lock:
            self._reap_idle()
            self._pending_uploads[session_id] = (variable, df, profile, time.time())

    def pop_pending_upload(self, session_id):
        """Return and clear the pending (variable, df, profile) for this session, or None."""
        with self._lock:
            entry = self._pending_uploads.pop(session_id, None)
        if entry is None:
            return None
        variable, df, profile, _staged_at = entry
        return variable, df, profile

    def stage_pending_workbook(self, session_id, variable, named_profiles):
        with self._lock:
            self._reap_idle()
            self._pending_workbooks[session_id] = (variable, named_profiles, time.time())

    def get_pending_workbook(self, session_id):
        """(variable, [(sheet_name, profile), ...]) or None. Refreshes its TTL."""
        with self._lock:
            entry = self._pending_workbooks.get(session_id)
            if entry is None:
                return None
            variable, named_profiles, _ = entry
            self._pending_workbooks[session_id] = (variable, named_profiles, time.time())
            return variable, named_profiles

    def discard_pending_workbook(self, session_id):
        with self._lock:
            self._pending_workbooks.pop(session_id, None)

    def discard_pending_upload(self, session_id):
        with self._lock:
            self._pending_uploads.pop(session_id, None)

    def restart(self, session_id):
        with self._lock:
            worker = self._workers.pop(session_id, None)
            self._pending_uploads.pop(session_id, None)
            self._pending_workbooks.pop(session_id, None)
            # The bound DataFrame this profile describes dies with the
            # worker below -- keeping the profile around would let the
            # guided module keep generating example code against columns
            # that no longer exist in the fresh namespace.
            self._session_profiles.pop(session_id, None)
            self._session_styles.pop(session_id, None)
        if worker is not None:
            worker.terminate()
        return True

    def shutdown_all(self):
        with self._lock:
            for worker in self._workers.values():
                worker.terminate()
            self._workers.clear()
