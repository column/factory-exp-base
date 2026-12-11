"use client"

import * as React from "react"
import { NumericFormat, type NumericFormatProps } from "react-number-format"

import { cn } from "@/lib/utils"

type AmountInputProps = Omit<
  NumericFormatProps,
  "value" | "onValueChange" | "customInput" | "getInputRef" | "prefix"
> & {
  /** Canonical decimal string, e.g. `""` or `"1234.56"`. */
  value: string
  /** Called with the unformatted decimal string (no grouping separators). */
  onValueChange: (value: string) => void
  /** Node rendered before the input, e.g. a currency symbol. */
  prefix?: React.ReactNode
  /** Class for the row wrapping the prefix and input on a shared baseline. */
  containerClassName?: string
  inputRef?: React.Ref<HTMLInputElement>
}

function AmountInput({
  value,
  onValueChange,
  prefix,
  containerClassName,
  className,
  inputRef,
  ...props
}: AmountInputProps) {
  return (
    <div className={cn("flex items-baseline", containerClassName)}>
      {prefix}
      <NumericFormat
        data-slot="amount-input"
        getInputRef={inputRef}
        value={value}
        onValueChange={(values) => onValueChange(values.value)}
        thousandSeparator=","
        decimalScale={2}
        fixedDecimalScale
        allowNegative={false}
        inputMode="decimal"
        className={cn(
          "w-full bg-transparent px-0 outline-none placeholder:text-gray-400 disabled:pointer-events-none disabled:opacity-50",
          className
        )}
        {...props}
      />
    </div>
  )
}

export { AmountInput }
export type { AmountInputProps }
