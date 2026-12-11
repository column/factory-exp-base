"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { TextOverflow, type TextOverflowAlign } from "@/components/ui/overflow"

type TimestampAlign = TextOverflowAlign

interface TimestampProps extends React.ComponentProps<"span"> {
  /** ISO timestamp or Date object */
  date: string | Date
  /** Display content (the relative time or formatted date shown by default) */
  children: React.ReactNode
  /** Format function for the hover state. Defaults to UTC string. */
  formatHover?: (date: Date) => string
  /** Alignment of the hover text relative to the trigger. Defaults to "left". */
  align?: TimestampAlign
}

function defaultFormatUTC(date: Date): string {
  return date.toLocaleString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
    timeZoneName: "short",
  })
}

function Timestamp({
  date,
  children,
  formatHover = defaultFormatUTC,
  align = "left",
  className,
  ...props
}: TimestampProps) {
  const parsed = React.useMemo(
    () => (date instanceof Date ? date : new Date(date)),
    [date]
  )
  const hoverText = React.useMemo(
    () => formatHover(parsed),
    [parsed, formatHover]
  )

  return (
    <TextOverflow
      data-slot="timestamp"
      align={align}
      delay={0}
      alwaysShow
      nowrap
      hoverContent={hoverText}
      className={cn("cursor-pointer", className)}
      {...props}
    >
      {children}
    </TextOverflow>
  )
}

export { Timestamp, defaultFormatUTC }
export type { TimestampProps, TimestampAlign }
