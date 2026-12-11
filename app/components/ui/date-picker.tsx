"use client"

import * as React from "react"
import { CalendarIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { dateMatchModifiers, type Matcher } from "react-day-picker"

import { inputVariants } from "@/components/ui/input"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { cn } from "@/lib/utils"

// e.g. "Friday September 25, 2026"
const defaultFormatDate = (date: Date) =>
  `${date.toLocaleDateString("en-US", { weekday: "long" })} ${date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  })}`

// The calendar is one continuous strip of week rows that slides vertically
// between months, so a week shared by two months is a single row that just
// restyles its days rather than appearing twice.

const ROW_HEIGHT_PX = 28
const ROW_GAP_PX = 8
const ROW_PITCH_PX = ROW_HEIGHT_PX + ROW_GAP_PX
const VIEWPORT_BLEED_PX = 4
const VIEWPORT_FADE_PX = 12
const fadeMask = (fade: string) =>
  `linear-gradient(to bottom, transparent, black ${fade}, black calc(100% - ${fade}), transparent)`
const SLIDE_EASE = [0.4, 0, 0.2, 1] as const
const JUMP_NUDGE_PX = 24
const SLIDE_TRANSITION =
  "duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] motion-reduce:transition-none"

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"]

// Weeks are indexed from a fixed Sunday so every week has a stable key.
const EPOCH_SUNDAY = new Date(2000, 0, 2)
const DAY_MS = 24 * 60 * 60 * 1000

const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
const startOfMonth = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), 1)
const addMonths = (date: Date, months: number) =>
  new Date(date.getFullYear(), date.getMonth() + months, 1)
const endOfMonth = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth() + 1, 0)
const isSameDay = (a: Date | undefined, b: Date | undefined) =>
  !!a &&
  !!b &&
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate()
const isSameMonth = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
// Math.round absorbs DST-shortened/lengthened days.
const dayIndexOf = (date: Date) =>
  Math.round(
    (new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() -
      EPOCH_SUNDAY.getTime()) /
      DAY_MS
  )
const weekIndexOf = (date: Date) => Math.floor(dayIndexOf(date) / 7)
const weekStart = (weekIndex: number) => addDays(EPOCH_SUNDAY, weekIndex * 7)
const monthWeeks = (month: Date) => ({
  first: weekIndexOf(startOfMonth(month)),
  last: weekIndexOf(endOfMonth(month)),
})

const ordinal = (day: number) => {
  const tens = day % 100
  if (tens >= 11 && tens <= 13) return `${day}th`
  return `${day}${{ 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th"}`
}

// e.g. "Sat, Sep 26th"
const formatShortDay = (date: Date) =>
  `${date.toLocaleDateString("en-US", { weekday: "short" })}, ${date.toLocaleDateString("en-US", { month: "short" })} ${ordinal(date.getDate())}`

const formatMonth = (month: Date) =>
  month.toLocaleDateString("en-US", { month: "long", year: "numeric" })

const NAV_GROUP_CLASS =
  "inline-flex h-6 shrink-0 items-stretch overflow-hidden rounded-md shadow-btn-muted transition-[box-shadow,scale] duration-200 hover:shadow-btn-muted-hover has-[button:active:not(:disabled)]:scale-[0.975] dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08)] dark:hover:shadow-[0_0_0_1px_rgb(255_255_255/0.16)]"
const TODAY_BUTTON_CLASS =
  "flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] bg-blue-50 text-[10px] leading-none font-semibold text-primary tabular-nums transition-[background-color,color,box-shadow,scale] duration-200 outline-none select-none hover:bg-blue-100 focus-visible:bg-blue-100 focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.95] disabled:pointer-events-none disabled:opacity-40 dark:bg-blue-900/40 dark:text-blue-300 dark:hover:bg-blue-900/60 dark:focus-visible:bg-blue-900/60"
const NAV_BUTTON_CLASS =
  "flex w-6 cursor-pointer items-center justify-center text-gray-600 transition-colors duration-200 outline-none select-none hover:bg-gray-50 hover:text-gray-700 focus-visible:bg-gray-50 focus-visible:text-gray-700 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-40 dark:text-gray-100 dark:hover:bg-white/5 dark:focus-visible:bg-white/5 [&_svg]:size-3"

interface DayProps {
  date: Date
  isSelected: boolean
  isToday: boolean
  isOutside: boolean
  isDisabled: boolean
  isFocusTarget: boolean
  isHidden: boolean
  onSelect: (date: Date) => void
  onFocusDate: (date: Date) => void
  buttonRef: (el: HTMLButtonElement | null) => void
}

function Day({
  date,
  isSelected: selected,
  isToday: today,
  isOutside: outside,
  isDisabled: disabled,
  isFocusTarget,
  isHidden,
  onSelect,
  onFocusDate,
  buttonRef,
}: DayProps) {
  return (
    <div role="gridcell" aria-selected={selected || undefined} className="h-7">
      <button
        ref={buttonRef}
        type="button"
        tabIndex={isFocusTarget && !isHidden ? 0 : -1}
        aria-disabled={disabled || undefined}
        aria-label={date.toLocaleDateString("en-US", {
          weekday: "long",
          month: "long",
          day: "numeric",
          year: "numeric",
        })}
        data-day={date.toLocaleDateString()}
        onClick={() => !disabled && onSelect(date)}
        onFocus={() => onFocusDate(date)}
        className={cn(
          "h-7 w-full cursor-pointer rounded-[5px] text-sm leading-7 font-medium text-foreground transition-[background-color,color,box-shadow] duration-200 outline-none",
          "focus-visible:ring-[3px] focus-visible:ring-ring/50",
          !selected && !disabled && "hover:bg-gray-100 dark:hover:bg-white/5",
          outside &&
            "text-gray-400 hover:text-gray-500 dark:text-gray-600 dark:hover:text-gray-500",
          today &&
            !selected &&
            "bg-blue-50 text-primary hover:bg-blue-100 dark:bg-blue-900/40 dark:text-blue-300 dark:hover:bg-blue-900/60",
          selected && "bg-primary text-white",
          disabled &&
            "cursor-not-allowed text-gray-300 hover:text-gray-300 dark:text-gray-700 dark:hover:text-gray-700",
          disabled &&
            today &&
            !selected &&
            "text-blue-450 hover:bg-blue-50 hover:text-blue-450 dark:text-blue-400/70 dark:hover:bg-blue-900/40 dark:hover:text-blue-400/70"
        )}
      >
        {date.getDate()}
      </button>
    </div>
  )
}

interface DatePickerCalendarProps {
  selected: Date | undefined
  onSelect: (date: Date) => void
  /** Selects without closing the picker. */
  onReset: (date: Date) => void
  resetDate?: Date
  disabledDays?: Matcher | Matcher[]
}

function DatePickerCalendar({
  selected,
  onSelect,
  onReset,
  resetDate: resetDateProp,
  disabledDays,
}: DatePickerCalendarProps) {
  const reduceMotion = useReducedMotion()
  const today = React.useMemo(() => new Date(), [])
  const [month, setMonth] = React.useState(() =>
    startOfMonth(selected ?? today)
  )
  const [direction, setDirection] = React.useState(1)
  const [focusDate, setFocusDate] = React.useState<Date>(
    () => selected ?? today
  )
  const shouldFocus = React.useRef(true)
  // Keyed per strip so a strip crossfading out can't unregister its replacement's buttons.
  const dayRefs = React.useRef(new Map<string, HTMLButtonElement>())

  const isDisabled = React.useCallback(
    (date: Date) =>
      disabledDays ? dateMatchModifiers(date, disabledDays) : false,
    [disabledDays]
  )
  const isMonthFullyDisabled = React.useCallback(
    (target: Date) => {
      if (!disabledDays) return false
      for (let d = startOfMonth(target); isSameMonth(d, target); d = addDays(d, 1)) {
        if (!isDisabled(d)) return false
      }
      return true
    },
    [disabledDays, isDisabled]
  )

  // Jumps of more than one month crossfade instead of sliding, since the old
  // month's rows fall outside the rendered window.
  const [jumpKey, setJumpKey] = React.useState(0)

  const goToMonth = (target: Date) => {
    const next = startOfMonth(target)
    if (isSameMonth(next, month)) return
    const monthDelta =
      (next.getFullYear() - month.getFullYear()) * 12 +
      next.getMonth() -
      month.getMonth()
    setDirection(monthDelta > 0 ? 1 : -1)
    if (Math.abs(monthDelta) > 1) setJumpKey((key) => key + 1)
    setMonth(next)
  }

  const [anchorWeek] = React.useState(() => monthWeeks(month).first)
  const view = monthWeeks(month)
  const prev = monthWeeks(addMonths(month, -1))
  const next = monthWeeks(addMonths(month, 1))
  const weekIndexes: number[] = []
  for (let w = prev.first; w <= next.last; w++) weekIndexes.push(w)

  const viewRows = view.last - view.first + 1
  const viewportHeight = viewRows * ROW_PITCH_PX - ROW_GAP_PX
  const stripOffset = (view.first - anchorWeek) * ROW_PITCH_PX

  React.useEffect(() => {
    if (!shouldFocus.current) return
    shouldFocus.current = false
    dayRefs.current
      .get(`${jumpKey}:${dayIndexOf(focusDate)}`)
      ?.focus({ preventScroll: true })
  }, [focusDate, month, jumpKey])

  const moveFocus = (target: Date) => {
    shouldFocus.current = true
    setFocusDate(target)
    goToMonth(target)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, () => Date> = {
      ArrowLeft: () => addDays(focusDate, -1),
      ArrowRight: () => addDays(focusDate, 1),
      ArrowUp: () => addDays(focusDate, -7),
      ArrowDown: () => addDays(focusDate, 7),
      Home: () => addDays(focusDate, -focusDate.getDay()),
      End: () => addDays(focusDate, 6 - focusDate.getDay()),
      PageUp: () =>
        new Date(focusDate.getFullYear(), focusDate.getMonth() - 1, Math.min(focusDate.getDate(), endOfMonth(addMonths(focusDate, -1)).getDate())),
      PageDown: () =>
        new Date(focusDate.getFullYear(), focusDate.getMonth() + 1, Math.min(focusDate.getDate(), endOfMonth(addMonths(focusDate, 1)).getDate())),
    }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    moveFocus(move())
  }

  const navigate = (delta: number) => {
    const target = addMonths(month, delta)
    goToMonth(target)
    if (!isSameMonth(focusDate, target)) {
      setFocusDate(
        selected && isSameMonth(selected, target)
          ? selected
          : isSameMonth(today, target)
            ? today
            : target
      )
    }
  }

  const resetDate = resetDateProp ?? today
  const reset = () => {
    goToMonth(resetDate)
    setFocusDate(resetDate)
    onReset(resetDate)
  }

  const label = formatMonth(month)

  return (
    <div data-slot="date-picker-calendar" className="flex flex-col gap-2">
      <div className="flex h-7 items-center gap-2">
        <div
          aria-live="polite"
          className="relative flex h-7 min-w-0 flex-1 overflow-clip"
          style={{ maskImage: fadeMask("7px"), WebkitMaskImage: fadeMask("7px") }}
        >
          <AnimatePresence initial={false} custom={direction} mode="popLayout">
            <motion.span
              key={label}
              custom={direction}
              variants={{
                enter: (dir: number) => ({ y: dir * 14, opacity: 0 }),
                center: { y: 0, opacity: 1 },
                exit: (dir: number) => ({ y: dir * -14, opacity: 0 }),
              }}
              initial="enter"
              animate="center"
              exit="exit"
              transition={
                reduceMotion ? { duration: 0 } : { duration: 0.3, ease: SLIDE_EASE }
              }
              className="text-sm leading-7 font-medium whitespace-nowrap text-foreground select-none"
            >
              {label}
            </motion.span>
          </AnimatePresence>
        </div>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`Return to ${formatShortDay(resetDate)}`}
                className={TODAY_BUTTON_CLASS}
                disabled={isDisabled(resetDate)}
                onClick={reset}
              >
                {today.getDate()}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">
              Return to {formatShortDay(resetDate)}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <div className={NAV_GROUP_CLASS}>
          <button
            type="button"
            aria-label="Previous month"
            className={NAV_BUTTON_CLASS}
            disabled={isMonthFullyDisabled(addMonths(month, -1))}
            onClick={() => navigate(-1)}
          >
            <ChevronUpIcon />
          </button>
          <div
            aria-hidden
            className="w-px bg-[rgb(43_49_67/0.075)] dark:bg-white/10"
          />
          <button
            type="button"
            aria-label="Next month"
            className={NAV_BUTTON_CLASS}
            disabled={isMonthFullyDisabled(addMonths(month, 1))}
            onClick={() => navigate(1)}
          >
            <ChevronDownIcon />
          </button>
        </div>
      </div>

      <div role="grid" aria-label={label} onKeyDown={handleKeyDown}>
        <div role="row" className="grid grid-cols-7 gap-2">
          {WEEKDAYS.map((weekday) => (
            <div
              key={weekday}
              role="columnheader"
              className="h-7 text-center text-[13px] leading-7 font-normal text-muted-foreground select-none"
            >
              {weekday}
            </div>
          ))}
        </div>
        <div
          className={cn(
            // `clip`, not `hidden`, so focusing a day can't scroll the strip out of place.
            "relative mt-2 overflow-clip transition-[height]",
            SLIDE_TRANSITION
          )}
          style={{
            height: viewportHeight + VIEWPORT_FADE_PX * 2,
            margin: `${ROW_GAP_PX - VIEWPORT_FADE_PX}px -${VIEWPORT_BLEED_PX}px -${VIEWPORT_FADE_PX}px`,
            maskImage: fadeMask(`${VIEWPORT_FADE_PX}px`),
            WebkitMaskImage: fadeMask(`${VIEWPORT_FADE_PX}px`),
          }}
        >
          <AnimatePresence initial={false} custom={direction}>
            <motion.div
              key={jumpKey}
              custom={direction}
              variants={{
                enter: (dir: number) => ({ y: dir * JUMP_NUDGE_PX, opacity: 0 }),
                center: { y: 0, opacity: 1 },
                exit: (dir: number) => ({ y: dir * -JUMP_NUDGE_PX, opacity: 0 }),
              }}
              initial="enter"
              animate="center"
              exit="exit"
              transition={
                reduceMotion ? { duration: 0 } : { duration: 0.3, ease: SLIDE_EASE }
              }
              className="absolute inset-0"
            >
              <div
                className={cn("absolute transition-transform", SLIDE_TRANSITION)}
                style={{
                  inset: `${VIEWPORT_FADE_PX}px ${VIEWPORT_BLEED_PX}px auto`,
                  transform: `translateY(${-stripOffset}px)`,
                }}
              >
                {weekIndexes.map((weekIndex) => {
                  const start = weekStart(weekIndex)
                  const isHidden = weekIndex < view.first || weekIndex > view.last
                  return (
                    <div
                      key={weekIndex}
                      role="row"
                      aria-hidden={isHidden || undefined}
                      className={cn(
                        "absolute inset-x-0 grid grid-cols-7 gap-2 transition-opacity",
                        SLIDE_TRANSITION,
                        isHidden && "pointer-events-none opacity-0"
                      )}
                      style={{ top: (weekIndex - anchorWeek) * ROW_PITCH_PX }}
                    >
                      {Array.from({ length: 7 }, (_, dayOfWeek) => {
                        const date = addDays(start, dayOfWeek)
                        const dayIndex = dayIndexOf(date)
                        return (
                          <Day
                            key={dayIndex}
                            date={date}
                            isSelected={isSameDay(date, selected)}
                            isToday={isSameDay(date, today)}
                            isOutside={!isSameMonth(date, month)}
                            isDisabled={isDisabled(date)}
                            isFocusTarget={isSameDay(date, focusDate)}
                            isHidden={isHidden}
                            onSelect={onSelect}
                            onFocusDate={setFocusDate}
                            buttonRef={(el) => {
                              const refKey = `${jumpKey}:${dayIndex}`
                              if (el) dayRefs.current.set(refKey, el)
                              else dayRefs.current.delete(refKey)
                            }}
                          />
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </div>
  )
}

interface DatePickerProps {
  value: Date | undefined
  onValueChange: (date: Date | undefined) => void
  /** Days that can't be picked, e.g. `{ before: tomorrow }`. */
  disabledDays?: Matcher | Matcher[]
  /** Where the calendar's "today" button returns to and selects. Defaults to today. */
  defaultDate?: Date
  placeholder?: string
  formatDate?: (date: Date) => string
  trailing?: React.ReactNode
  clearable?: boolean
  disabled?: boolean
  id?: string
  inputSize?: "default" | "sm"
  className?: string
  "aria-invalid"?: boolean
  onOpenChange?: (open: boolean) => void
}

function DatePicker({
  value,
  onValueChange,
  disabledDays,
  defaultDate,
  placeholder = "Select a date",
  formatDate = defaultFormatDate,
  trailing,
  clearable = false,
  disabled,
  id,
  inputSize = "default",
  className,
  "aria-invalid": ariaInvalid,
  onOpenChange,
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        onOpenChange?.(next)
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          data-slot="date-picker"
          disabled={disabled}
          aria-invalid={ariaInvalid || undefined}
          className={cn(
            inputVariants({ inputSize }),
            "flex cursor-pointer items-center gap-2 text-left",
            "focus-visible:[--input-border-color:var(--color-blue-500)] focus-visible:[--input-ring-color:rgb(69_117_205/0.15)] focus-visible:[--input-ring-size:3px]",
            "data-[state=open]:bg-white data-[state=open]:[--input-border-color:var(--color-blue-500)] data-[state=open]:[--input-ring-color:rgb(69_117_205/0.15)] data-[state=open]:[--input-ring-size:3px] dark:data-[state=open]:bg-input/30",
            className
          )}
        >
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              !value && "text-[rgb(175_176_179)]"
            )}
          >
            {value ? formatDate(value) : placeholder}
          </span>
          {trailing}
          <CalendarIcon className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        // Inline so it fully replaces the popover's default ring and shadow.
        className="w-[280px] rounded-xl p-4 [--date-picker-shadow:0_0_0_1px_rgb(78_81_90/0.075),0_4px_8px_rgb(87_90_100/0.1),0_8px_16px_rgb(87_90_100/0.05)] dark:[--date-picker-shadow:0_0_0_1px_rgb(255_255_255/0.1)]"
        style={{ boxShadow: "var(--date-picker-shadow)" }}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <DatePickerCalendar
          selected={value}
          disabledDays={disabledDays}
          resetDate={defaultDate}
          onReset={onValueChange}
          onSelect={(date) => {
            onValueChange(clearable && isSameDay(date, value) ? undefined : date)
            setOpen(false)
            onOpenChange?.(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

export { DatePicker }
export type { DatePickerProps }
