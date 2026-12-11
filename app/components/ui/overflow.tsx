"use client"

import * as React from "react"
import { createPortal } from "react-dom"

import { cn } from "@/lib/utils"

type TextOverflowAlign = "left" | "right"

/** Px of breathing room from viewport edge */
const VIEWPORT_MARGIN = 16
/** Px of breathing room from the edges of an enclosing container (a table) */
const CONTAINER_MARGIN = 4
/** Must match the pill's horizontal padding (px-2.5 = 10px) */
const PILL_PADDING_X = 10
/** Must match the pill's vertical padding (py-1.5 = 6px) */
const PILL_PADDING_Y = 6
/** Must match the pill's ring width (ring-1), which draws outside its box */
const PILL_RING = 1

const roundToDevicePixel = (value: number, round: (value: number) => number = Math.round) => {
  const pixelRatio = window.devicePixelRatio || 1
  return round(value * pixelRatio) / pixelRatio
}

// Clamps a pill's start edge so the pill stays within [min, max], rounding inward so margins are never undercut.
const clampEdge = (edge: number, width: number, min: number, max: number) =>
  Math.max(roundToDevicePixel(min, Math.ceil), roundToDevicePixel(Math.min(edge, max - width), Math.floor))

interface TextOverflowProps extends React.ComponentProps<"span"> {
  /** Alignment of the reveal pill relative to the text. Defaults to "left". */
  align?: TextOverflowAlign
  /** Delay in ms before showing the reveal on hover. Defaults to 500. */
  delay?: number
  /**
   * Content to show in the hover pill. If omitted, the full `children` text
   * is shown (useful for truncation reveal). If provided, that content is
   * shown instead (useful for showing alternate text like a formatted date).
   */
  hoverContent?: React.ReactNode
  /**
   * When true, the pill is always enabled on hover regardless of whether
   * the text is truncated. Defaults to false (pill only shows when truncated).
   */
  alwaysShow?: boolean
  /**
   * When true, the hover pill stays on a single line. Defaults to false
   * (pill can wrap to multiple lines).
   */
  nowrap?: boolean
  /** Extra classes merged onto the reveal pill (e.g. to restyle its surface). */
  pillClassName?: string
}

function TextOverflow({
  align = "left",
  delay = 500,
  hoverContent,
  alwaysShow = false,
  nowrap = false,
  pillClassName,
  children,
  className,
  ...props
}: TextOverflowProps) {
  const textRef = React.useRef<HTMLSpanElement>(null)
  const pillRef = React.useRef<HTMLSpanElement>(null)
  // The reveal anchors to this box's edges (not the text end), so it aligns to the column when the
  // consumer sizes the box wider than the text (e.g. w-full).
  const containerRef = React.useRef<HTMLSpanElement>(null)
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const [truncated, setTruncated] = React.useState(false)
  const [visible, setVisible] = React.useState(false)
  const [mounted, setMounted] = React.useState(false)
  // Separate from `mounted` so the pill mounts hidden, then flips to shown next frame (otherwise it
  // mounts already-visible and the fade never plays).
  const [show, setShow] = React.useState(false)
  const [position, setPosition] = React.useState<{
    top: number
    left?: number
    right?: number
    maxWidth: number
  } | null>(null)
  const [textStyle, setTextStyle] = React.useState<React.CSSProperties>({})

  const shouldShow = alwaysShow || truncated

  // Check if text is actually truncated
  const checkTruncation = React.useCallback(() => {
    if (alwaysShow) return
    const el = textRef.current
    if (!el) return
    setTruncated(el.scrollWidth > el.clientWidth)
  }, [alwaysShow])

  React.useEffect(() => {
    checkTruncation()
    const el = textRef.current
    if (!el) return
    const observer = new ResizeObserver(checkTruncation)
    observer.observe(el)
    return () => observer.disconnect()
  }, [checkTruncation, children])

  // Calculate fixed position and mount pill before making it visible
  React.useEffect(() => {
    if (!visible || !textRef.current) {
      // Animate out, then unmount once the transition has finished.
      setShow(false)
      const unmountTimer = setTimeout(() => {
        setMounted(false)
        setPosition(null)
      }, 200)
      return () => clearTimeout(unmountTimer)
    }

    const rect = (containerRef.current ?? textRef.current).getBoundingClientRect()
    const computed = window.getComputedStyle(textRef.current)
    setTextStyle({
      fontSize: computed.fontSize,
      fontWeight: computed.fontWeight,
      fontFamily: computed.fontFamily,
      letterSpacing: computed.letterSpacing,
      lineHeight: computed.lineHeight
    })
    const viewportWidth = window.innerWidth
    const top = roundToDevicePixel(rect.top - PILL_PADDING_Y)

    if (align === "right") {
      setPosition({
        top,
        right: roundToDevicePixel(viewportWidth - rect.right - PILL_PADDING_X),
        maxWidth: Math.floor(rect.right + PILL_PADDING_X - VIEWPORT_MARGIN)
      })
    } else {
      setPosition({
        top,
        left: roundToDevicePixel(rect.left - PILL_PADDING_X),
        maxWidth: Math.floor(viewportWidth - rect.left + PILL_PADDING_X - VIEWPORT_MARGIN)
      })
    }

    setMounted(true)
  }, [visible, align])

  // Once the pill has a size: keep it inside the viewport and any enclosing container, and center a single-line
  // pill on the trigger, which matches the top-anchored position when the pill is exactly the trigger's height.
  React.useLayoutEffect(() => {
    if (!mounted || !position || !pillRef.current || !containerRef.current) return
    const size = window.getComputedStyle(pillRef.current)
    const width = parseFloat(size.width)
    const viewportWidth = window.innerWidth
    const bounds = containerRef.current.closest('[role="table"]')?.getBoundingClientRect()
    const viewportInset = VIEWPORT_MARGIN + PILL_RING
    const containerInset = CONTAINER_MARGIN + PILL_RING
    const minX = Math.max(viewportInset, bounds ? bounds.left + containerInset : 0)
    const maxX = Math.min(viewportWidth - viewportInset, bounds ? bounds.right - containerInset : viewportWidth)
    let { left, right, top } = position
    if (left !== undefined) {
      left = clampEdge(left, width, minX, maxX)
    }
    if (right !== undefined) {
      right = clampEdge(right, width, viewportWidth - maxX, viewportWidth - minX)
    }
    if (nowrap) {
      const rect = containerRef.current.getBoundingClientRect()
      top = roundToDevicePixel(rect.top + rect.height / 2 - parseFloat(size.height) / 2)
    }
    if (left !== position.left || right !== position.right || top !== position.top) {
      setPosition({ ...position, left, right, top })
    }
  }, [mounted, position, nowrap])

  // Once mounted + positioned, flip to shown next frame so the enter transition animates.
  React.useEffect(() => {
    if (!mounted || !position || !visible) return
    const raf = requestAnimationFrame(() => setShow(true))
    return () => cancelAnimationFrame(raf)
  }, [mounted, position, visible])

  function handleMouseEnter() {
    if (!shouldShow) return
    if (delay === 0) {
      setVisible(true)
    } else {
      timerRef.current = setTimeout(() => setVisible(true), delay)
    }
  }

  function handleMouseLeave() {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setVisible(false)
  }

  const pillContent = hoverContent ?? children

  const pill = mounted && position && (
    <span
      ref={pillRef}
      data-slot="overflow-reveal"
      className={cn(
        "pointer-events-none fixed z-50 flex transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-[opacity,transform]",
        align === "right" ? "origin-right" : "origin-left",
        show ? "scale-100 opacity-100" : "scale-95 opacity-0"
      )}
      style={{
        top: position.top,
        left: position.left,
        right: position.right
      }}
    >
      <span
        className={cn(
          "inline-block bg-popover px-2.5 py-1.5 text-secondary-foreground shadow-sm ring-1 ring-black/5 dark:ring-white/15 dark:shadow-[0_4px_12px_-2px_rgb(0_0_0/0.4)]",
          nowrap ? "whitespace-nowrap rounded-full" : "text-pretty rounded-xl",
          pillClassName
        )}
        style={{
          maxWidth: nowrap ? undefined : position.maxWidth,
          ...textStyle
        }}
      >
        {pillContent}
      </span>
    </span>
  )

  return (
    <span
      ref={containerRef}
      data-slot="overflow"
      className={cn(
        "relative inline-flex max-w-full",
        shouldShow && "cursor-pointer",
        className
      )}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      {...props}
    >
      <span
        ref={textRef}
        data-slot="overflow-text"
        className="invisible truncate"
        aria-hidden="true"
      >
        {children}
      </span>
      <span
        data-slot="overflow-visible-text"
        className={cn(
          "absolute inset-0 truncate transition-opacity duration-100",
          visible ? "opacity-0" : "opacity-100"
        )}
      >
        {children}
      </span>
      {typeof document !== "undefined" &&
        pill &&
        createPortal(pill, document.body)}
    </span>
  )
}

export { TextOverflow }
export type { TextOverflowProps, TextOverflowAlign }
