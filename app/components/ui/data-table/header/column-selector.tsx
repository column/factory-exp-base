"use client"

import * as React from "react"
import { EllipsisIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  getColumnId,
  type DataTableColumnDef,
  type DataTableColumnVisibility,
} from "@/components/ui/data-table/data-table"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

interface DataTableColumnSelectorProps<TData>
  extends Omit<React.ComponentProps<typeof Button>, "value" | "children"> {
  columns: DataTableColumnDef<TData>[]
  value: DataTableColumnVisibility
  onValueChange: (value: DataTableColumnVisibility) => void
  title?: string
}

function DataTableColumnSelector<TData>({
  columns,
  value,
  onValueChange,
  title = "Columns",
  ...props
}: DataTableColumnSelectorProps<TData>) {
  const options = columns.flatMap((column) => {
    const label =
      column.label ?? (typeof column.header === "string" ? column.header : "")

    return label ? [{ id: getColumnId(column), label }] : []
  })

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          data-slot="data-table-column-selector"
          type="button"
          variant="muted"
          size="icon-xs"
          aria-label={title}
          {...props}
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{title}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {options.map((option) => (
            <DropdownMenuCheckboxItem
              key={option.id}
              checked={value[option.id] !== false}
              onCheckedChange={(checked) =>
                onValueChange({ ...value, [option.id]: checked === true })
              }
              onSelect={(event) => event.preventDefault()}
            >
              {option.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export { DataTableColumnSelector }
export type { DataTableColumnSelectorProps }
