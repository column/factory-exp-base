"use client"

import { DataTableAmountCell } from "@/components/ui/data-table/cells/amount-cell"
import { DataTableCell } from "@/components/ui/data-table/cells/cell"
import { DataTableColumnSelector } from "@/components/ui/data-table/header/column-selector"
import { DataTable as DataTableRoot } from "@/components/ui/data-table/data-table"
import { DataTablePagination } from "@/components/ui/data-table/footer/pagination"
import { DataTableSelectCell } from "@/components/ui/data-table/cells/select-cell"
import { DataTableTextCell } from "@/components/ui/data-table/cells/text-cell"

const DataTable = Object.assign(DataTableRoot, {
  AmountCell: DataTableAmountCell,
  Cell: DataTableCell,
  ColumnSelector: DataTableColumnSelector,
  Pagination: DataTablePagination,
  SelectCell: DataTableSelectCell,
  TextCell: DataTableTextCell,
})

export { DataTable }
export type {
  DataTableCellContext,
  DataTableColumn,
  DataTableColumnDef,
  DataTableColumnSticky,
  DataTableColumnVisibility,
  DataTableDisplayColumn,
  DataTableProps,
  DataTableVariant,
} from "@/components/ui/data-table/data-table"
export type { DataTableAmountCellProps } from "@/components/ui/data-table/cells/amount-cell"
export type { DataTableColumnSelectorProps } from "@/components/ui/data-table/header/column-selector"
export type { DataTablePaginationProps } from "@/components/ui/data-table/footer/pagination"
export type {
  DataTableSelectCellOption,
  DataTableSelectCellProps,
} from "@/components/ui/data-table/cells/select-cell"
export type { DataTableTextCellProps } from "@/components/ui/data-table/cells/text-cell"
