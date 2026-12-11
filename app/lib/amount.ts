export interface AmountFormat {
  formatter: Intl.NumberFormat
  fractionDigits: number
  symbol: string
}

const amountFormats = new Map<string, AmountFormat>()

/** Unknown currency codes fall back to a plain two-decimal number with no symbol. */
export function getAmountFormat(currency: string): AmountFormat {
  let format = amountFormats.get(currency)

  if (!format) {
    let formatter: Intl.NumberFormat

    try {
      formatter = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
      })
    } catch {
      formatter = new Intl.NumberFormat("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    }

    format = {
      formatter,
      fractionDigits: formatter.resolvedOptions().maximumFractionDigits ?? 2,
      symbol:
        formatter.formatToParts(0).find((part) => part.type === "currency")
          ?.value ?? "",
    }
    amountFormats.set(currency, format)
  }

  return format
}

export function toAmountDraft(
  value: number | null | undefined,
  fractionDigits: number
) {
  return value == null
    ? ""
    : (value / 10 ** fractionDigits).toFixed(fractionDigits)
}

export function parseAmountDraft(draft: string, fractionDigits: number) {
  const amount = Number(draft)

  return draft === "" || !Number.isFinite(amount)
    ? undefined
    : Math.round(amount * 10 ** fractionDigits)
}

/** Formats an amount in minor units, e.g. `"$1,234.56"`. */
export function formatAmount(value: number, currency: string) {
  const { formatter, fractionDigits } = getAmountFormat(currency)
  return formatter.format(value / 10 ** fractionDigits)
}
