"use client"

import * as React from "react"
import { NumericFormat } from "react-number-format"

import {
  DataTableCell,
  inlineInputClassName,
  inlineInputWrapperClassName,
} from "@/components/ui/data-table/cells/cell"
import { inputVariants } from "@/components/ui/input"
import { getAmountFormat, parseAmountDraft, toAmountDraft } from "@/lib/amount"
import { cn } from "@/lib/utils"

interface DataTableAmountInputProps {
  value: number | null | undefined
  fractionDigits: number
  symbol: string
  onValueChange?: (value: number | undefined) => void
  placeholder?: string
  disabled?: boolean
  isBold?: boolean
  className?: string
}

function DataTableAmountInput({
  value,
  fractionDigits,
  symbol,
  onValueChange,
  placeholder,
  disabled = false,
  isBold = false,
  className,
}: DataTableAmountInputProps) {
  const [draft, setDraft] = React.useState(() =>
    toAmountDraft(value, fractionDigits)
  )
  const [synced, setSynced] = React.useState({ value, fractionDigits })

  if (!Object.is(synced.value, value) || synced.fractionDigits !== fractionDigits) {
    setSynced({ value, fractionDigits })
    if (
      synced.fractionDigits !== fractionDigits ||
      parseAmountDraft(draft, fractionDigits) !== (value ?? undefined)
    ) {
      setDraft(toAmountDraft(value, fractionDigits))
    }
  }

  return (
    <label
      data-table-input=""
      className={cn(inlineInputWrapperClassName, className)}
    >
      <NumericFormat
        data-slot="data-table-amount-input"
        value={draft}
        valueIsNumericString
        onValueChange={(values, sourceInfo) => {
          setDraft(values.value)
          if (sourceInfo.source === "event") {
            onValueChange?.(parseAmountDraft(values.value, fractionDigits))
          }
        }}
        prefix={symbol}
        thousandSeparator=","
        decimalScale={fractionDigits}
        fixedDecimalScale
        inputMode="decimal"
        placeholder={
          placeholder ??
          `${symbol}0${fractionDigits > 0 ? `.${"0".repeat(fractionDigits)}` : ""}`
        }
        disabled={disabled}
        className={cn(
          inputVariants({ inputSize: "sm" }),
          inlineInputClassName,
          "tabular-nums",
          isBold && "font-medium"
        )}
      />
    </label>
  )
}

interface DataTableAmountCellProps {
  value: number | null | undefined
  currency: string
  isEditable?: boolean
  onValueChange?: (value: number | undefined) => void
  isColorized?: boolean
  isBold?: boolean
  note?: React.ReactNode
  placeholder?: string
  disabled?: boolean
  className?: string
}

function DataTableAmountCell({
  value,
  currency,
  isEditable = false,
  onValueChange,
  isColorized = false,
  isBold = false,
  note,
  placeholder,
  disabled,
  className,
}: DataTableAmountCellProps) {
  const { formatter, fractionDigits, symbol } = getAmountFormat(currency)

  if (isEditable) {
    return (
      <DataTableAmountInput
        value={value}
        fractionDigits={fractionDigits}
        symbol={symbol}
        onValueChange={onValueChange}
        placeholder={placeholder}
        disabled={disabled}
        isBold={isBold}
        className={className}
      />
    )
  }

  return (
    <DataTableCell
      className={cn(
        "tabular-nums",
        isColorized && value != null && value > 0
          ? "text-success"
          : "text-foreground",
        isBold && "font-medium",
        className
      )}
    >
      {value != null && formatter.format(value / 10 ** fractionDigits)}
      {note != null && (
        <span className="truncate text-xs text-muted-foreground">{note}</span>
      )}
    </DataTableCell>
  )
}

export { DataTableAmountCell }
export type { DataTableAmountCellProps }
