import { type FlagIconProps } from "../flag-icon"
import { currencyFlags, type CurrencyCode } from "../currency-map"

export { currencyFlags, type CurrencyCode } from "../currency-map"

export interface CurrencyFlagProps extends FlagIconProps {
  /** ISO 4217 currency code (e.g. `"USD"`). Falls back to USD when unknown. */
  currency?: string
}

/** Renders the circular flag for a currency code, falling back to USD. */
export function CurrencyFlag({ currency, ...props }: CurrencyFlagProps) {
  const Flag = (currency && currencyFlags[currency as CurrencyCode]) || currencyFlags.USD
  return <Flag {...props} />
}
