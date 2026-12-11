"use client"

import * as React from "react"
import { NumericFormat } from "react-number-format"

import { inputVariants } from "@/components/ui/input"
import { getAmountFormat, parseAmountDraft, toAmountDraft } from "@/lib/amount"
import { cn } from "@/lib/utils"

interface MoneyInputProps {
  /** Amount in the currency's minor units (e.g. cents for USD). */
  value: number | null | undefined
  currency: string
  onValueChange?: (value: number | undefined) => void
  onBlur?: React.FocusEventHandler<HTMLInputElement>
  placeholder?: string
  disabled?: boolean
  id?: string
  name?: string
  inputSize?: "default" | "sm"
  className?: string
  "aria-invalid"?: boolean
  inputRef?: React.Ref<HTMLInputElement>
}

function MoneyInput({
  value,
  currency,
  onValueChange,
  onBlur,
  placeholder,
  disabled,
  id,
  name,
  inputSize = "default",
  className,
  "aria-invalid": ariaInvalid,
  inputRef,
}: MoneyInputProps) {
  const { fractionDigits, symbol } = getAmountFormat(currency)
  const prefix = symbol ? `${symbol} ` : ""

  // Local draft so partial input like "1." isn't reformatted mid-typing.
  const [draft, setDraft] = React.useState(() =>
    toAmountDraft(value, fractionDigits)
  )
  const [synced, setSynced] = React.useState({ value, fractionDigits })

  if (
    !Object.is(synced.value, value) ||
    synced.fractionDigits !== fractionDigits
  ) {
    setSynced({ value, fractionDigits })
    if (
      synced.fractionDigits !== fractionDigits ||
      parseAmountDraft(draft, fractionDigits) !== (value ?? undefined)
    ) {
      setDraft(toAmountDraft(value, fractionDigits))
    }
  }

  return (
    <NumericFormat
      data-slot="money-input"
      getInputRef={inputRef}
      id={id}
      name={name}
      value={draft}
      valueIsNumericString
      onValueChange={(values, sourceInfo) => {
        setDraft(values.value)
        if (sourceInfo.source === "event") {
          onValueChange?.(parseAmountDraft(values.value, fractionDigits))
        }
      }}
      onBlur={onBlur}
      prefix={prefix}
      thousandSeparator=","
      decimalScale={fractionDigits}
      fixedDecimalScale
      allowNegative={false}
      inputMode="decimal"
      placeholder={
        placeholder ??
        `${prefix}0${fractionDigits > 0 ? `.${"0".repeat(fractionDigits)}` : ""}`
      }
      disabled={disabled}
      aria-invalid={ariaInvalid || undefined}
      className={cn(
        inputVariants({ inputSize }),
        "text-sm leading-4 font-normal tracking-normal normal-nums",
        className
      )}
    />
  )
}

export { MoneyInput }
export type { MoneyInputProps }
