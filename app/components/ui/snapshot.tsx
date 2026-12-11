"use client"

import * as React from "react"
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  PencilIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import {
  Card,
  CardHeader,
  CardTitle,
  CardAction,
  CardContent,
} from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "@/components/ui/table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Checkbox } from "@/components/ui/checkbox"
import { Timestamp } from "@/components/ui/timestamp"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

const TRANSFER_TYPES = [
  "ACH Debit",
  "ACH Credit",
  "Book",
  "Check",
  "International wire",
  "Wire",
  "Realtime",
] as const

type TransferType = (typeof TRANSFER_TYPES)[number]

const TRANSFER_TYPE_LABELS: Record<TransferType, string> = {
  "ACH Debit": "ACH Debit",
  "ACH Credit": "ACH Credit",
  "Book": "Book",
  "Check": "Check",
  "International wire": "Intl Wire",
  "Wire": "Wire",
  "Realtime": "Realtime",
}

const TRANSFER_STATUSES = [
  "issued",
  "submitted",
  "completed",
  "returned",
  "canceled",
] as const

type TransferStatus = (typeof TRANSFER_STATUSES)[number]

type TransferDirection = "incoming" | "outgoing"

interface Transfer {
  /** Unique transfer ID */
  id: string
  /** Dollar amount of the transfer */
  amount: number
  /** Transfer rail/method */
  type: TransferType
  /** Current status */
  status: TransferStatus
  /** Whether this is incoming or outgoing */
  direction: TransferDirection
  /** ISO timestamp */
  timestamp: string
  /** Optional link target */
  href?: string
}

interface SnapshotFilter {
  /** Filter by direction */
  direction?: TransferDirection | "all"
  /** Filter by transfer types */
  types?: TransferType[]
  /** Filter by statuses */
  statuses?: TransferStatus[]
  /** Minimum amount */
  minAmount?: number
  /** Maximum amount */
  maxAmount?: number
}

interface SnapshotProps extends Omit<React.ComponentProps<"div">, "title"> {
  /** Snapshot title */
  title: string
  /** List of transfers to display */
  transfers: Transfer[]
  /** Current filter config */
  filter?: SnapshotFilter
  /** Called when a transfer row is clicked */
  onTransferClick?: (transfer: Transfer) => void
  /** Called when filters are saved from the edit dialog */
  onFilterChange?: (filter: SnapshotFilter) => void
  /** Card size variant */
  size?: "default" | "sm"
}

// ---------------------------------------------------------------------------
// Horizontal fade edges
// ---------------------------------------------------------------------------

const FADE_SIZE = 32
const FADE_DURATION = 150

function easeOut(t: number) {
  return 1 - (1 - t) ** 3
}

function useAnimatedValue(target: boolean, duration: number) {
  const [value, setValue] = React.useState(target ? 1 : 0)
  const rafRef = React.useRef<number>(0)
  const startRef = React.useRef<{ time: number; from: number } | null>(null)

  React.useEffect(() => {
    const to = target ? 1 : 0
    const currentValue = value
    startRef.current = { time: performance.now(), from: currentValue }

    function tick(now: number) {
      if (!startRef.current) return
      const elapsed = now - startRef.current.time
      const progress = Math.min(elapsed / duration, 1)
      const eased = easeOut(progress)
      const next = startRef.current.from + (to - startRef.current.from) * eased
      setValue(next)
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(tick)
      }
    }

    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, duration])

  return value
}

function useHorizontalFade() {
  const [showLeft, setShowLeft] = React.useState(false)
  const [showRight, setShowRight] = React.useState(false)
  const ref = React.useRef<HTMLDivElement>(null)

  const leftFade = useAnimatedValue(showLeft, FADE_DURATION)
  const rightFade = useAnimatedValue(showRight, FADE_DURATION)

  React.useEffect(() => {
    const el = ref.current
    if (!el) return

    function update() {
      if (!el) return
      const { scrollLeft, scrollWidth, clientWidth } = el
      setShowLeft(scrollLeft > 2)
      setShowRight(scrollLeft + clientWidth < scrollWidth - 2)
    }

    update()
    el.addEventListener("scroll", update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)

    return () => {
      el.removeEventListener("scroll", update)
      observer.disconnect()
    }
  }, [])

  const maskStyle: React.CSSProperties | undefined = (() => {
    if (leftFade === 0 && rightFade === 0) return undefined
    const leftSize = Math.round(leftFade * FADE_SIZE)
    const rightSize = Math.round(rightFade * FADE_SIZE)
    const gradient = `linear-gradient(to right, rgba(0,0,0,${1 - leftFade}) 0px, black ${leftSize}px, black calc(100% - ${rightSize}px), rgba(0,0,0,${1 - rightFade}) 100%)`
    return {
      maskImage: gradient,
      WebkitMaskImage: gradient,
    }
  })()

  return { ref, maskStyle }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatCurrency(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(value)
}

function formatUTC(timestamp: string): string {
  return new Date(timestamp).toLocaleString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "short",
  })
}

function formatRelativeTime(timestamp: string): string {
  const now = Date.now()
  const then = new Date(timestamp).getTime()
  const diffMs = now - then

  const seconds = Math.floor(diffMs / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (days > 0) return `${days}d ago`
  if (hours > 0) return `${hours}h ago`
  if (minutes > 0) return `${minutes}m ago`
  return "just now"
}

const statusStyles: Record<TransferStatus, string> = {
  issued: "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
  submitted:
    "bg-yellow-50 text-yellow-700 dark:bg-yellow-950 dark:text-yellow-300",
  completed:
    "bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-300",
  returned: "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300",
  canceled: "bg-gray-50 text-gray-500 dark:bg-gray-900 dark:text-gray-400",
}

// ---------------------------------------------------------------------------
// Edit Dialog
// ---------------------------------------------------------------------------

function SnapshotEditDialog({
  title,
  filter = {},
  onFilterChange,
  children,
}: {
  title: string
  filter?: SnapshotFilter
  onFilterChange?: (filter: SnapshotFilter) => void
  children: React.ReactNode
}) {
  const [direction, setDirection] = React.useState<string>(
    filter.direction ?? "all"
  )
  const [selectedTypes, setSelectedTypes] = React.useState<Set<TransferType>>(
    new Set(filter.types ?? TRANSFER_TYPES)
  )
  const [selectedStatuses, setSelectedStatuses] = React.useState<
    Set<TransferStatus>
  >(new Set(filter.statuses ?? TRANSFER_STATUSES))
  const [minAmount, setMinAmount] = React.useState(
    filter.minAmount?.toString() ?? ""
  )
  const [maxAmount, setMaxAmount] = React.useState(
    filter.maxAmount?.toString() ?? ""
  )

  function toggleType(type: TransferType) {
    setSelectedTypes((prev) => {
      const next = new Set(prev)
      if (next.has(type)) {
        next.delete(type)
      } else {
        next.add(type)
      }
      return next
    })
  }

  function toggleStatus(status: TransferStatus) {
    setSelectedStatuses((prev) => {
      const next = new Set(prev)
      if (next.has(status)) {
        next.delete(status)
      } else {
        next.add(status)
      }
      return next
    })
  }

  function handleSave() {
    onFilterChange?.({
      direction: direction as TransferDirection | "all",
      types: Array.from(selectedTypes),
      statuses: Array.from(selectedStatuses),
      minAmount: minAmount ? parseFloat(minAmount) : undefined,
      maxAmount: maxAmount ? parseFloat(maxAmount) : undefined,
    })
  }

  return (
    <Dialog>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Edit Snapshot</DialogTitle>
          <DialogDescription>
            Configure the filters for &ldquo;{title}&rdquo;
          </DialogDescription>
        </DialogHeader>

        <div data-slot="snapshot-edit-form" className="grid gap-5">
          {/* Direction */}
          <div className="grid gap-2">
            <Label>Direction</Label>
            <Select value={direction} onValueChange={setDirection}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="incoming">Incoming</SelectItem>
                <SelectItem value="outgoing">Outgoing</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Amount range */}
          <div className="grid gap-2">
            <Label>Amount range</Label>
            <div className="grid grid-cols-2 gap-3">
              <Input
                type="number"
                placeholder="Min"
                value={minAmount}
                onChange={(e) => setMinAmount(e.target.value)}
              />
              <Input
                type="number"
                placeholder="Max"
                value={maxAmount}
                onChange={(e) => setMaxAmount(e.target.value)}
              />
            </div>
          </div>

          {/* Transfer types */}
          <div className="grid gap-2.5">
            <Label>Transfer types</Label>
            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
              {TRANSFER_TYPES.map((type) => (
                <label
                  key={type}
                  className="flex items-center gap-2 text-sm cursor-pointer"
                >
                  <Checkbox
                    checked={selectedTypes.has(type)}
                    onCheckedChange={() => toggleType(type)}
                  />
                  {type}
                </label>
              ))}
            </div>
          </div>

          {/* Statuses */}
          <div className="grid gap-2.5">
            <Label>Statuses</Label>
            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
              {TRANSFER_STATUSES.map((status) => (
                <label
                  key={status}
                  className="flex items-center gap-2 text-sm capitalize cursor-pointer"
                >
                  <Checkbox
                    checked={selectedStatuses.has(status)}
                    onCheckedChange={() => toggleStatus(status)}
                  />
                  {status}
                </label>
              ))}
            </div>
          </div>
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="muted">Cancel</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button onClick={handleSave}>Save filters</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Direction Icon
// ---------------------------------------------------------------------------

function DirectionIcon({
  direction,
  className,
}: {
  direction: TransferDirection
  className?: string
}) {
  const isIncoming = direction === "incoming"
  const Icon = isIncoming ? ArrowDownLeftIcon : ArrowUpRightIcon

  return (
    <span
      data-slot="snapshot-direction-icon"
      className={cn(
        "inline-flex size-4 items-center justify-center text-gray-400 dark:text-gray-500",
        className
      )}
    >
      <Icon className="size-3.5" />
    </span>
  )
}

// ---------------------------------------------------------------------------
// Snapshot
// ---------------------------------------------------------------------------

function Snapshot({
  title,
  transfers,
  filter,
  onTransferClick,
  onFilterChange,
  size = "default",
  className,
  ...props
}: SnapshotProps) {
  const { ref: fadeRef, maskStyle } = useHorizontalFade()

  return (
    <Card
      data-slot="snapshot"
      size={size}
      className={cn("overflow-hidden rounded-lg gap-0 py-0 shadow-none", className)}
      {...props}
    >
      <CardHeader className="grid-rows-[auto] gap-0 items-center border-b px-4 pt-3 pb-2 [.border-b]:pb-2">
        <CardTitle className="text-sm font-medium tracking-tight">{title}</CardTitle>
        <CardAction className="self-center">
          <SnapshotEditDialog
            title={title}
            filter={filter}
            onFilterChange={onFilterChange}
          >
            <Button
              variant="muted"
              size="icon-xs"
              aria-label="Edit snapshot filters"
            >
              <PencilIcon />
            </Button>
          </SnapshotEditDialog>
        </CardAction>
      </CardHeader>
      <CardContent className="px-0 py-0">
        <div
          ref={fadeRef}
          className="overflow-x-auto [&_[data-slot=table-container]]:overflow-visible"
          style={maskStyle}
        >
        <Table>
          <TableBody>
            {transfers.map((transfer) => {
              const isClickable = !!(onTransferClick || transfer.href)

              const row = (
                <TableRow
                  key={transfer.id}
                  data-slot="snapshot-row"
                  className={cn(
                    isClickable &&
                      "cursor-pointer hover:bg-muted/50 active:bg-muted"
                  )}
                  onClick={
                    onTransferClick
                      ? () => onTransferClick(transfer)
                      : undefined
                  }
                >
                  <TableCell className="pl-4 w-[16px] pr-0">
                    <DirectionIcon direction={transfer.direction} />
                  </TableCell>
                  <TableCell className="w-full pl-1.5">
                    <span className="font-medium tracking-tight">
                      {formatCurrency(transfer.amount)}
                    </span>
                  </TableCell>
                  <TableCell className="font-medium text-muted-foreground">
                    {TRANSFER_TYPE_LABELS[transfer.type]}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn(
                        "capitalize border-transparent",
                        statusStyles[transfer.status]
                      )}
                    >
                      {transfer.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="pr-4 text-right text-xs text-muted-foreground">
                    <Timestamp date={transfer.timestamp} align="right">
                      {formatRelativeTime(transfer.timestamp)}
                    </Timestamp>
                  </TableCell>
                </TableRow>
              )

              if (transfer.href && !onTransferClick) {
                return (
                  <a
                    key={transfer.id}
                    href={transfer.href}
                    className="contents"
                  >
                    {row}
                  </a>
                )
              }

              return row
            })}
          </TableBody>
        </Table>
        </div>
      </CardContent>
    </Card>
  )
}

export {
  Snapshot,
  SnapshotEditDialog,
  DirectionIcon,
  TRANSFER_TYPES,
  TRANSFER_STATUSES,
  formatRelativeTime,
}

export type {
  SnapshotProps,
  SnapshotFilter,
  Transfer,
  TransferType,
  TransferStatus,
  TransferDirection,
}
