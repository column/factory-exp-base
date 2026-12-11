"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

export interface FlagIconProps extends React.ComponentProps<"svg"> {
  /** Rendered width and height in pixels. Defaults to 24 (the native asset size). */
  size?: number
}

/**
 * Base wrapper for the circular flag icons (currency + country sets).
 *
 * Replaces the legacy `styled-components` `IconBase` from `@column/column-ui-kit`
 * with a plain Tailwind-friendly `<svg>`. Every flag is authored against a
 * `0 0 24 24` viewBox; `size` controls the rendered pixel dimensions.
 */
function FlagIcon({ size = 24, className, children, ...props }: FlagIconProps) {
  return (
    <svg
      data-slot="flag-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cn("block shrink-0", className)}
      {...props}
    >
      {children}
    </svg>
  )
}

export { FlagIcon }
