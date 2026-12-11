"use client"

import * as React from "react"

import {
  DataTableCell,
  inlineInputClassName,
  inlineInputWrapperClassName,
} from "@/components/ui/data-table/cells/cell"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

interface DataTableTextCellProps
  extends Omit<
    React.ComponentProps<typeof Input>,
    "value" | "onChange" | "children"
  > {
  value?: string
  onValueChange?: (value: string) => void
  isEditable?: boolean
  displayVariant?: "normal" | "monospaced"
  weight?: "normal" | "medium" | "semibold"
  children?: React.ReactNode
}

function DataTableTextCell({
  value,
  onValueChange,
  isEditable = false,
  displayVariant = "normal",
  weight,
  className,
  children,
  ...props
}: DataTableTextCellProps) {
  const textClassName = cn(
    "text-foreground",
    displayVariant === "monospaced" && "font-mono",
    weight === "normal" && "font-normal",
    weight === "medium" && "font-medium",
    weight === "semibold" && "font-semibold"
  )

  if (!isEditable) {
    return (
      <DataTableCell className={className}>
        <span className={cn("truncate", textClassName)}>{value}</span>
        {children}
      </DataTableCell>
    )
  }

  return (
    <label
      data-table-input=""
      className={cn(inlineInputWrapperClassName, className)}
    >
      <Input
        inputSize="sm"
        value={value ?? ""}
        onChange={(event) => onValueChange?.(event.target.value)}
        className={cn(inlineInputClassName, textClassName)}
        {...props}
      />
    </label>
  )
}

export { DataTableTextCell }
export type { DataTableTextCellProps }
