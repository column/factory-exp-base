"use client"

import * as React from "react"
import { Slider as SliderPrimitive } from "radix-ui"
import { motion, useSpring, useTransform } from "motion/react"

import { cn } from "@/lib/utils"
import { progressColors, type ProgressColor } from "@/components/ui/progress"

function useDarkMode() {
  const [isDark, setIsDark] = React.useState(() =>
    typeof document !== "undefined"
      ? document.documentElement.classList.contains("dark")
      : false
  )

  React.useEffect(() => {
    const el = document.documentElement
    const observer = new MutationObserver(() => {
      setIsDark(el.classList.contains("dark"))
    })
    observer.observe(el, { attributes: true, attributeFilter: ["class"] })
    return () => observer.disconnect()
  }, [])

  return isDark
}

const springConfig = { stiffness: 500, damping: 20, mass: 0.6 }

function SliderThumb({ isDark }: { isDark: boolean }) {
  const [isActive, setIsActive] = React.useState(false)
  const scaleRaw = useSpring(1, springConfig)
  const scale = useTransform(scaleRaw, (v) => v)

  React.useEffect(() => {
    scaleRaw.set(isActive ? 1.25 : 1)
  }, [isActive, scaleRaw])

  return (
    <SliderPrimitive.Thumb asChild>
      <motion.span
        data-slot="slider-thumb"
        className={cn(
          "block size-4 shrink-0 rounded-full bg-white outline-none",
          "disabled:pointer-events-none disabled:opacity-50",
          "focus-visible:inset-shadow-[0_0_0_1px_var(--color-blue-500)] focus-visible:shadow-[0_0_0_3px_oklch(0.541_0.167_262.9/0.1)]",
          "dark:bg-gray-950 dark:focus-visible:inset-shadow-[0_0_0_1px_var(--color-blue-500)] dark:focus-visible:shadow-[0_0_0_3px_oklch(0.541_0.167_262.9/0.25)]",
        )}
        style={{
          scale,
          boxShadow: isDark
            ? "0 0 0 1px rgba(255,255,255,0.12), 0 1px 3px 0 rgba(0,0,0,0.4)"
            : "0 0 0 1px rgba(0,0,0,0.1), 0 1px 3px 0 rgba(0,0,0,0.1), 0 1px 2px -1px rgba(0,0,0,0.1)",
        }}
        onPointerDown={() => setIsActive(true)}
        onPointerUp={() => setIsActive(false)}
        onPointerCancel={() => setIsActive(false)}
        onPointerLeave={() => { if (isActive) setIsActive(false) }}
      />
    </SliderPrimitive.Thumb>
  )
}

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  color = "blue",
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> & {
  color?: ProgressColor
}) {
  const _values = React.useMemo(
    () =>
      Array.isArray(value)
        ? value
        : Array.isArray(defaultValue)
          ? defaultValue
          : [min, max],
    [value, defaultValue, min, max]
  )

  const isDark = useDarkMode()
  const colors = progressColors[color]

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      className={cn(
        "relative flex w-full touch-none items-center select-none data-[disabled]:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-44 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col",
        className
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className="relative grow overflow-hidden rounded-full data-[orientation=horizontal]:h-2 data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-2"
        style={{
          backgroundColor: isDark ? colors.trackDark : colors.track,
          boxShadow: isDark ? colors.shadowDark : colors.shadow,
        }}
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className="absolute rounded-full data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full"
          style={{
            backgroundColor: isDark ? colors.indicatorDark : colors.indicator,
          }}
        />
      </SliderPrimitive.Track>
      {Array.from({ length: _values.length }, (_, index) => (
        <SliderThumb key={index} isDark={isDark} />
      ))}
    </SliderPrimitive.Root>
  )
}

export { Slider }
