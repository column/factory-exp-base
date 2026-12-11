"use client"

import * as React from "react"
import { ChevronDown } from "lucide-react"
import {
  AsYouType,
  type CountryCode,
  getCountries,
  getCountryCallingCode,
  getExampleNumber,
  isSupportedCountry,
  isValidPhoneNumber as isValidLibPhoneNumber,
  parsePhoneNumberFromString,
} from "libphonenumber-js"
import examples from "libphonenumber-js/examples.mobile.json"

import { cn } from "@/lib/utils"
import { AnimatedCheckIcon } from "@/components/ui/animated-check-icon"
import { Button } from "@/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { CountryFlag } from "@/components/ui/flags/country"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

const regionNames =
  typeof Intl !== "undefined" && "DisplayNames" in Intl
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : undefined

const PHONE_COUNTRIES = getCountries()
  .map((code) => ({ code, name: regionNames?.of(code) ?? code, dial: `+${getCountryCallingCode(code)}` }))
  .sort((a, b) => a.name.localeCompare(b.name))

const toCountry = (code: string | undefined, fallback: CountryCode = "US"): CountryCode => {
  const upper = code?.toUpperCase()
  return upper && isSupportedCountry(upper) ? upper : fallback
}

/**
 * The stored form of a number: `+<calling code>-<national number>`, e.g. `+49-301234567`. It's the
 * international format Column's API accepts (no spaces), and it keeps the country with the number.
 */
function formatPhoneValue(country: CountryCode, nationalNumber: string) {
  return nationalNumber ? `+${getCountryCallingCode(country)}-${nationalNumber}` : ""
}

/** Splits a stored number into its country and national number; numbers without a `+` are read as US. */
function parsePhoneValue(value: string | undefined, fallback: CountryCode) {
  if (!value?.trim()) {
    return { country: fallback, nationalNumber: "" }
  }
  const parsed = parsePhoneNumberFromString(value, value.trim().startsWith("+") ? undefined : "US")
  if (!parsed) {
    return { country: fallback, nationalNumber: value.replace(/\D/g, "") }
  }
  // Calling codes are shared (+1 is the US, Canada and more), so keep the fallback when it matches.
  const country =
    parsed.country ??
    (parsed.countryCallingCode === getCountryCallingCode(fallback)
      ? fallback
      : PHONE_COUNTRIES.find(({ dial }) => dial === `+${parsed.countryCallingCode}`)?.code) ??
    fallback
  return { country, nationalNumber: parsed.nationalNumber }
}

/** Whether a stored number (or a US-style one without a `+`) is a real number for its country. */
function isValidPhoneNumber(value: string) {
  return isValidLibPhoneNumber(value, value.trim().startsWith("+") ? undefined : "US")
}

/** A national (significant) number the way the country writes it, e.g. `301234567` in Germany is `030 1234567`. */
const formatNational = (country: CountryCode, nationalNumber: string) => {
  if (!nationalNumber) {
    return ""
  }
  const parsed = parsePhoneNumberFromString(`+${getCountryCallingCode(country)}${nationalNumber}`)
  return parsed?.formatNational() ?? new AsYouType(country).input(nationalNumber)
}

// Searching "+44" or "44" matches calling codes exactly; anything else matches names and ISO codes by substring
// (cmdk's fuzzy scoring would also rank +244 and +54 for "+44").
const matchCountry = (value: string, search: string) => {
  const query = search.trim().toLowerCase()
  const [name, dial, code] = value.split("|")
  if (/^\+?\d+$/.test(query)) {
    const digits = query.replace("+", "")
    return dial === `+${digits}` ? 1 : dial.startsWith(`+${digits}`) ? 0.5 : 0
  }
  if (code === query) return 1
  return name.startsWith(query) ? 0.9 : name.includes(query) ? 0.5 : 0
}

// A fixed slot so rows line up when a country has no flag.
const FlagSlot = ({ country }: { country: string }) => (
  <span className="flex size-4 shrink-0 items-center justify-center">
    <CountryFlag country={country} size={16} className="rounded-full" />
  </span>
)

interface PhoneCountrySelectProps {
  value: CountryCode
  onChange: (country: CountryCode) => void
  disabled?: boolean
}

function PhoneCountrySelect({ value, onChange, disabled }: PhoneCountrySelectProps) {
  const [open, setOpen] = React.useState(false)
  const selected = PHONE_COUNTRIES.find(({ code }) => code === value)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="sm"
          disabled={disabled}
          aria-label={`Country code: ${selected?.name ?? value}`}
          className="gap-1.5 rounded-md px-2 shadow-none tabular-nums"
        >
          <FlagSlot country={value} />
          {selected?.dial}
          <ChevronDown className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={8} className="w-72 p-0">
        <Command filter={matchCountry}>
          <CommandInput placeholder="Search country or code…" />
          <CommandList>
            <CommandEmpty>No results found</CommandEmpty>
            <CommandGroup>
              {PHONE_COUNTRIES.map((country) => (
                <CommandItem
                  key={country.code}
                  value={`${country.name.toLowerCase()}|${country.dial}|${country.code.toLowerCase()}`}
                  onSelect={() => {
                    onChange(country.code)
                    setOpen(false)
                  }}
                >
                  <FlagSlot country={country.code} />
                  <span className="truncate">{country.name}</span>
                  {/* The check sits before the code, so codes line up with the row's own padding on the right. */}
                  <span className="ml-auto flex shrink-0 items-center gap-1.5 text-muted-foreground tabular-nums">
                    {country.code === value && <AnimatedCheckIcon checked />}
                    {country.dial}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

type PhoneInputProps = Omit<React.ComponentProps<"input">, "value" | "defaultValue" | "onChange" | "type"> & {
  /** The stored number, `+<calling code>-<national number>` (see `formatPhoneValue`). */
  value?: string
  onChange?: (value: string) => void
  /** ISO 3166-1 alpha-2 country used until a number is entered, e.g. the beneficiary's bank's country. */
  defaultCountry?: string
}

/**
 * A phone number with a country picker in front. Picking a country sets the calling code and formats the
 * number as it's typed, the way that country writes it; pasting an international number (`+44 …`) picks the
 * country for you.
 */
function PhoneInput({
  value,
  onChange,
  defaultCountry,
  disabled,
  placeholder,
  className,
  ...props
}: PhoneInputProps) {
  const fallback = toCountry(defaultCountry)
  const [country, setCountry] = React.useState(() => parsePhoneValue(value, fallback).country)
  const [text, setText] = React.useState(() => {
    const parsed = parsePhoneValue(value, fallback)
    return formatNational(parsed.country, parsed.nationalNumber)
  })
  const emitted = React.useRef(value)

  // Values set from outside (a reset, or editing an existing counterparty) replace what's shown.
  React.useEffect(() => {
    if (value === emitted.current) {
      return
    }
    emitted.current = value
    const parsed = parsePhoneValue(value, fallback)
    setCountry(parsed.country)
    setText(formatNational(parsed.country, parsed.nationalNumber))
    // Only an outside change to `value` should replace the text, not a new default country.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  // Until a number is typed, follow the default country.
  React.useEffect(() => {
    if (!text) {
      setCountry(fallback)
    }
    // Typing shouldn't re-run this; only a new default country should.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fallback])

  const emit = (nextCountry: CountryCode, nationalNumber: string) => {
    const next = formatPhoneValue(nextCountry, nationalNumber)
    emitted.current = next
    onChange?.(next)
  }

  const handleTextChange = (raw: string) => {
    if (raw.trim().startsWith("+")) {
      const formatter = new AsYouType()
      formatter.input(raw)
      const detected = formatter.getCountry()
      if (detected) {
        const nationalNumber = formatter.getNationalNumber()
        setCountry(detected)
        setText(formatNational(detected, nationalNumber))
        emit(detected, nationalNumber)
        return
      }
    }

    const formatter = new AsYouType(country)
    const formatted = formatter.input(raw)
    // Deleting keeps the raw text; reformatting would put back the space or bracket just removed.
    setText(raw.length < text.length ? raw : formatted)
    emit(country, formatter.getNationalNumber())
  }

  const handleCountryChange = (nextCountry: CountryCode) => {
    const digits = text.replace(/\D/g, "")
    const formatter = new AsYouType(nextCountry)
    setCountry(nextCountry)
    setText(digits ? formatter.input(digits) : "")
    emit(nextCountry, digits ? formatter.getNationalNumber() : "")
  }

  return (
    <InputGroup data-disabled={disabled || undefined} className={cn("h-10", className)}>
      <InputGroupAddon>
        <PhoneCountrySelect value={country} onChange={handleCountryChange} disabled={disabled} />
      </InputGroupAddon>
      <InputGroupInput
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        value={text}
        onChange={(event) => handleTextChange(event.target.value)}
        disabled={disabled}
        placeholder={placeholder ?? getExampleNumber(country, examples)?.formatNational()}
        className="tabular-nums"
        {...props}
      />
    </InputGroup>
  )
}

export { PhoneInput, formatPhoneValue, parsePhoneValue, isValidPhoneNumber }
export type { PhoneInputProps }
