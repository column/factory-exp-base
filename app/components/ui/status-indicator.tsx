"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const modeColors = {
  sandbox: {
    bg: "oklch(0.750 0.155 40.5)",
    border: "oklch(0.580 0.145 40.5)",
  },
  live: {
    bg: "oklch(0.695 0.119 165.5)",
    border: "oklch(0.529 0.100 165.5)",
  },
} as const

const statusIndicatorVariants = cva(
  "inline-flex shrink-0 items-center justify-center",
  {
    variants: {
      size: {
        sm: "size-3",
        default: "size-4",
        lg: "size-5",
        xl: "size-6",
      },
    },
    defaultVariants: {
      size: "default",
    },
  }
)

type StatusIndicatorMode = keyof typeof modeColors

function StatusIndicator({
  mode = "sandbox",
  size,
  className,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof statusIndicatorVariants> & {
    mode?: StatusIndicatorMode
  }) {
  const colors = modeColors[mode]

  return (
    <div
      data-slot="status-indicator"
      data-mode={mode}
      className={cn(statusIndicatorVariants({ size }), className)}
      style={{ "--status-border": colors.border } as React.CSSProperties}
      {...props}
    >
      <div
        className="size-1/2 rounded-full shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--status-border)_50%,transparent)] dark:shadow-none"
        style={{ backgroundColor: colors.bg }}
      />
    </div>
  )
}

export { StatusIndicator, modeColors as statusIndicatorColors }
export type { StatusIndicatorMode }
