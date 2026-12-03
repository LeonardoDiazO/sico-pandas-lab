import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MonacoEditorModule } from 'ngx-monaco-editor-v2';

import { AnalysisBlockComponent } from './analysis-block/analysis-block.component';
import { AnalysisDashboardComponent } from './analysis-dashboard/analysis-dashboard.component';
import { BoardFileDialogComponent } from './board-file-dialog/board-file-dialog.component';
import { CellResultComponent } from './cell-result/cell-result.component';
import { ChartCanvasComponent } from './chart-canvas/chart-canvas.component';
import { ChartHelperComponent } from './chart-helper/chart-helper.component';
import { CodeCellComponent } from './code-cell/code-cell.component';
import { ColumnClassificationComponent } from './column-classification/column-classification.component';
import { CompareCutsComponent } from './compare-cuts/compare-cuts.component';
import { CuadreLineComponent } from './cuadre/cuadre-line.component';
import { DashboardBoardComponent } from './dashboard-board/dashboard-board.component';
import { DataSourcePanelComponent } from './data-source-panel/data-source-panel.component';
import { DetailRowsDialogComponent } from './detail-rows/detail-rows-dialog.component';
import { ExplainChangeComponent } from './explain-change/explain-change.component';
import { ComputedColumnsComponent } from './computed-columns/computed-columns.component';
import { LoadedVariablesComponent } from './loaded-variables/loaded-variables.component';
import { ManualBuilderComponent } from './manual-builder/manual-builder.component';
import { ManualFiltersComponent } from './manual-filters/manual-filters.component';
import { NoCodeChartComponent } from './no-code-chart/no-code-chart.component';
import { NoCodeTableComponent } from './no-code-table/no-code-table.component';
import { SavedQueriesComponent } from './saved-queries/saved-queries.component';
import { TableFormatPickerComponent } from './table-format/table-format-picker.component';

@NgModule({
  declarations: [
    CellResultComponent,
    CodeCellComponent,
    DataSourcePanelComponent,
    ChartHelperComponent,
    LoadedVariablesComponent,
    NoCodeChartComponent,
    NoCodeTableComponent,
    SavedQueriesComponent,
    ColumnClassificationComponent,
    AnalysisDashboardComponent,
    AnalysisBlockComponent,
    ChartCanvasComponent,
    ManualFiltersComponent,
    ManualBuilderComponent,
    DashboardBoardComponent,
    DetailRowsDialogComponent,
    CuadreLineComponent,
    TableFormatPickerComponent,
    CompareCutsComponent,
    ExplainChangeComponent,
    ComputedColumnsComponent,
    BoardFileDialogComponent,
  ],
  imports: [CommonModule, FormsModule, MonacoEditorModule],
  exports: [
    CellResultComponent,
    CodeCellComponent,
    DataSourcePanelComponent,
    ChartHelperComponent,
    LoadedVariablesComponent,
    NoCodeChartComponent,
    NoCodeTableComponent,
    SavedQueriesComponent,
    ColumnClassificationComponent,
    AnalysisDashboardComponent,
    AnalysisBlockComponent,
    ChartCanvasComponent,
    ManualFiltersComponent,
    ManualBuilderComponent,
    DashboardBoardComponent,
    DetailRowsDialogComponent,
    CuadreLineComponent,
    TableFormatPickerComponent,
    CompareCutsComponent,
    ExplainChangeComponent,
    ComputedColumnsComponent,
    BoardFileDialogComponent,
    CommonModule,
    FormsModule,
  ],
})
export class SharedModule {}
