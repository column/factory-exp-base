"use client"

import * as React from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"

import {
  DataTablePagination,
  type DataTablePaginationProps,
} from "@/components/ui/data-table/footer/pagination"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { useHorizontalFade } from "@/hooks/use-horizontal-fade"
import { cn } from "@/lib/utils"

function useAnimatedHeight() {
  const containerRef = React.useRef<HTMLDivElement>(null)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const [height, setHeight] = React.useState<number | undefined>(undefined)
  const heightRef = React.useRef<number | undefined>(undefined)

  const measureHeight = React.useCallback(() => {
    const container = containerRef.current
    const content = contentRef.current

    if (!container || !content) {
      return
    }

    const computed = getComputedStyle(container)
    const borderHeight =
      (Number.parseFloat(computed.borderTopWidth || "0") || 0) +
      (Number.parseFloat(computed.borderBottomWidth || "0") || 0)
    const contentHeight = Math.ceil(
      content.getBoundingClientRect().height + borderHeight
    )
    const minHeight = Math.ceil(
      Number.parseFloat(computed.minHeight || "0") || 0
    )
    const nextHeight = Math.max(contentHeight, minHeight)

    if (heightRef.current !== nextHeight) {
      heightRef.current = nextHeight
      setHeight(nextHeight)
    }
  }, [])

  React.useLayoutEffect(() => {
    measureHeight()
  })

  React.useEffect(() => {
    const content = contentRef.current

    if (!content) {
      return
    }

    const observer = new ResizeObserver(() => measureHeight())
    observer.observe(content)

    return () => observer.disconnect()
  }, [measureHeight])

  return { containerRef, contentRef, height } as const
}

interface StickyLayout {
  offsets: number[]
  leftWidth: number
  rightWidth: number
}

function useStickyLayout(
  sides: (DataTableColumnSticky | undefined)[],
  columnsKey: string
) {
  const cellRefs = React.useRef<(HTMLDivElement | null)[]>([])
  const [layout, setLayout] = React.useState<StickyLayout>({
    offsets: [],
    leftWidth: 0,
    rightWidth: 0,
  })
  const layoutRef = React.useRef(layout)
  const sidesKey = sides.map((side) => side ?? "").join(",")

  React.useLayoutEffect(() => {
    const commit = (next: StickyLayout) => {
      const current = layoutRef.current
      if (
        current.leftWidth === next.leftWidth &&
        current.rightWidth === next.rightWidth &&
        current.offsets.length === next.offsets.length &&
        current.offsets.every((offset, index) => offset === next.offsets[index])
      ) {
        return
      }
      layoutRef.current = next
      setLayout(next)
    }

    const keys = sidesKey.split(",")

    if (!keys.some(Boolean)) {
      commit({ offsets: [], leftWidth: 0, rightWidth: 0 })
      return
    }

    const cells = cellRefs.current.slice(0, keys.length)

    const measure = () => {
      const widths = cells.map(
        (cell) => cell?.getBoundingClientRect().width ?? 0
      )
      const offsets = keys.map(() => 0)

      let leftWidth = 0
      keys.forEach((side, index) => {
        if (side === "left") {
          offsets[index] = leftWidth
          leftWidth += widths[index]
        }
      })

      let rightWidth = 0
      for (let index = keys.length - 1; index >= 0; index--) {
        if (keys[index] === "right") {
          offsets[index] = rightWidth
          rightWidth += widths[index]
        }
      }

      commit({ offsets, leftWidth, rightWidth })
    }

    measure()

    const observer = new ResizeObserver(measure)
    cells.forEach((cell) => {
      if (cell) {
        observer.observe(cell)
      }
    })

    return () => observer.disconnect()
  }, [columnsKey, sidesKey])

  const setCellRef = React.useCallback(
    (index: number, node: HTMLDivElement | null) => {
      cellRefs.current[index] = node
    },
    []
  )

  return { setCellRef, layout } as const
}

const scrollHintClassName =
  "pointer-events-none fixed top-0 left-0 z-[4] flex size-[22px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs transition-opacity duration-300 [&_svg]:size-3.5"

interface DataTableScrollHintsProps {
  containerRef: React.RefObject<HTMLDivElement | null>
  scrollRef: React.RefObject<HTMLDivElement | null>
  leftOffset: number
  rightOffset: number
  isDisabled: boolean
  layoutKey: unknown
}

function DataTableScrollHints({
  containerRef,
  scrollRef,
  leftOffset,
  rightOffset,
  isDisabled,
  layoutKey,
}: DataTableScrollHintsProps) {
  const leftHintRef = React.useRef<HTMLSpanElement>(null)
  const rightHintRef = React.useRef<HTMLSpanElement>(null)
  const [isRevealed, setIsRevealed] = React.useState(false)
  const {
    ref: observeEdges,
    showLeft,
    showRight,
  } = useHorizontalFade<HTMLDivElement>()
  const isVisible = isRevealed && !isDisabled

  React.useEffect(() => {
    observeEdges(scrollRef.current)

    return () => {
      observeEdges(null)
    }
  }, [observeEdges, scrollRef])

  React.useEffect(() => {
    const element = scrollRef.current

    if (!element) {
      return
    }

    let timeout: number | undefined

    const reveal = () => {
      if (element.scrollWidth - element.clientWidth <= 2) {
        return
      }

      setIsRevealed(true)
      window.clearTimeout(timeout)
      timeout = window.setTimeout(() => setIsRevealed(false), 1000)
    }

    element.addEventListener("scroll", reveal, { passive: true })
    element.addEventListener("mouseenter", reveal)

    return () => {
      element.removeEventListener("scroll", reveal)
      element.removeEventListener("mouseenter", reveal)
      window.clearTimeout(timeout)
    }
  }, [scrollRef])

  React.useLayoutEffect(() => {
    const container = containerRef.current
    const scrollElement = scrollRef.current

    if (!isVisible || !container || !scrollElement) {
      return
    }

    const rows = scrollElement.querySelectorAll(
      ':scope > [data-slot="data-table-row"]'
    )

    if (rows.length === 0) {
      return
    }

    const offsetY =
      (rows[0].getBoundingClientRect().top +
        rows[rows.length - 1].getBoundingClientRect().bottom) /
        2 -
      container.getBoundingClientRect().top

    let frame = 0

    const update = () => {
      frame = 0
      const rect = container.getBoundingClientRect()
      const y = rect.top + offsetY
      const placements = [
        {
          hint: leftHintRef.current,
          x:
            rect.left +
            container.clientLeft +
            (leftOffset > 0 ? leftOffset : 0.5 - container.clientLeft),
        },
        {
          hint: rightHintRef.current,
          x:
            rect.right -
            container.clientLeft -
            (rightOffset > 0 ? rightOffset : 0.5 - container.clientLeft),
        },
      ].flatMap(({ hint, x }) => {
        if (!hint) {
          return []
        }

        const hintRect = hint.getBoundingClientRect()
        const originX =
          hintRect.left +
          hintRect.width / 2 -
          (Number.parseFloat(hint.style.left) || 0)
        const originY =
          hintRect.top +
          hintRect.height / 2 -
          (Number.parseFloat(hint.style.top) || 0)

        return [{ hint, left: x - originX, top: y - originY }]
      })

      placements.forEach(({ hint, left, top }) => {
        hint.style.left = `${left}px`
        hint.style.top = `${top}px`
      })
    }

    const schedule = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(update)
      }
    }

    update()
    window.addEventListener("scroll", schedule, { capture: true, passive: true })
    window.addEventListener("resize", schedule)

    return () => {
      window.removeEventListener("scroll", schedule, { capture: true })
      window.removeEventListener("resize", schedule)
      if (frame !== 0) {
        cancelAnimationFrame(frame)
      }
    }
  }, [containerRef, isVisible, layoutKey, leftOffset, rightOffset, scrollRef])

  return (
    <>
      <span
        ref={leftHintRef}
        data-slot="data-table-scroll-hint"
        aria-hidden
        className={scrollHintClassName}
        style={{ opacity: isVisible && showLeft ? 1 : 0 }}
      >
        <ChevronLeftIcon />
      </span>
      <span
        ref={rightHintRef}
        data-slot="data-table-scroll-hint"
        aria-hidden
        className={scrollHintClassName}
        style={{ opacity: isVisible && showRight ? 1 : 0 }}
      >
        <ChevronRightIcon />
      </span>
    </>
  )
}

type DataTableVariant = "default" | "grid"

type DataTableColumnSticky = "left" | "right"

type DataTableColumnVisibility = Record<string, boolean | undefined>

interface DataTableCellContext<TData, TValue = unknown> {
  /** The resolved cell value (via `accessor`). */
  value: TValue
  /** The full row data object. */
  row: TData
  /** Zero-based row index within the data array. */
  rowIndex: number
  isEditable: boolean
}

interface DataTableColumn<TData, TValue = unknown> {
  /**
   * Column header content. Can be a string or React node.
   * Pass an empty string for a header-less column (e.g. actions).
   */
  header: React.ReactNode

  /**
   * Key on the row object to pull the cell value from.
   * Supports dot-notation in the type but resolved as a simple key lookup.
   */
  accessor: keyof TData & string

  id?: string

  label?: string

  /**
   * CSS grid track size for this column.
   *
   * Accepts any valid `grid-template-columns` track value:
   * - `"minmax(300px, auto)"`
   * - `"min-content"`
   * - `"1fr"`
   * - `"200px"`
   *
   * Defaults to `"auto"`.
   */
  width?: string

  /**
   * Custom cell renderer. When omitted the raw value is rendered via
   * `String(value)`.
   */
  cell?: (context: DataTableCellContext<TData, TValue>) => React.ReactNode

  /** Additional className applied to every cell (header + body) in this column. */
  className?: string

  sticky?: DataTableColumnSticky

  isEditable?: boolean

  footer?: React.ReactNode
}

interface DataTableDisplayColumn<TData>
  extends Omit<DataTableColumn<TData, any>, "accessor" | "id"> {
  id: string
  accessor?: undefined
}

type DataTableColumnDef<TData> =
  | DataTableColumn<TData, any>
  | DataTableDisplayColumn<TData>

interface DataTableProps<TData> extends Omit<
  React.ComponentProps<"div">,
  "children"
> {
  /** Column definitions controlling layout, headers, and cell rendering. */
  columns: DataTableColumnDef<TData>[]

  /** Array of row data objects. */
  data: TData[]

  /**
   * Unique key extractor for each row. Receives the row data and its index.
   * Defaults to the row index.
   */
  rowKey?: (row: TData, index: number) => React.Key

  /** Called when a row is clicked. */
  onRowClick?: (row: TData, index: number) => void

  /** Additional className for the header row. */
  headerClassName?: string

  /** Additional className applied to every body row. */
  rowClassName?: string | ((row: TData, index: number) => string)

  /** Shows a table-body loading overlay while preserving the header and rows. */
  isLoading?: boolean

  /** Optional content rendered inside the loading overlay. */
  loadingContent?: React.ReactNode

  /** Optional content rendered in the table body when there are no rows. */
  emptyContent?: React.ReactNode

  emptyMessage?: string

  variant?: DataTableVariant

  columnVisibility?: DataTableColumnVisibility

  rowAction?: (row: TData, index: number) => React.ReactNode

  headerAction?: React.ReactNode

  footer?: React.ReactNode

  pagination?: DataTablePaginationProps
}

const stickyGradientLeft =
  "after:pointer-events-none after:absolute after:inset-y-0 after:-right-3 after:w-3 after:bg-[linear-gradient(to_right,var(--data-table-sticky-bg)_0px,transparent_12px)]"

const stickyGradientRight =
  "before:pointer-events-none before:absolute before:inset-y-0 before:-left-3 before:w-3 before:bg-[linear-gradient(to_left,var(--data-table-sticky-bg)_0px,transparent_12px)]"

const actionMask =
  "before:pointer-events-none before:absolute before:inset-y-0 before:-left-3 before:w-3 before:bg-(--data-table-action-bg) before:[mask-image:linear-gradient(to_right,transparent_0px,black_16px,black_100%)] before:[mask-repeat:no-repeat] before:[mask-size:100%_100%]"

const cellContentReset =
  "[&>[data-slot=data-table-cell-content]]:h-auto [&>[data-slot=data-table-cell-content]]:p-0"

const gridCellClassName =
  "relative z-0 min-h-10 p-0 [transition:z-index_0s_200ms] has-[[data-table-input]:focus-within]:z-[4] has-[[data-table-input]:focus-within]:[transition-delay:0s] has-[[data-table-input]:hover]:z-[4] has-[[data-table-input]:hover]:[transition-delay:0s] has-[[data-table-input][data-state=open]]:z-[4] has-[[data-table-input][data-state=open]]:[transition-delay:0s]"

const mutedStickyBackground =
  "[--data-table-sticky-bg:color-mix(in_oklab,var(--color-muted)_50%,var(--color-background))]"

// Table surface theming, scoped to the table root so it never touches the global --color-border or
// other components: gray-100 borders and a gray-25 row-hover fill in light mode. Dark mode uses
// gray-800 / gray-850 so the border- and hover-vs-background contrast tracks the light-mode ratios
// (~1.2 / ~1.1) rather than the stronger gray-700 / gray-800 pairing.
const dataTableThemeClassName =
  "[--color-border:var(--color-gray-100)] dark:[--color-border:var(--color-gray-800)] [--data-table-row-hover-bg:var(--color-gray-25)] dark:[--data-table-row-hover-bg:var(--color-gray-850)]"

const rowClickIgnoreSelector =
  "a, button, input, select, textarea, [role='button'], [role='checkbox'], [role='combobox'], [data-table-input], [data-slot='data-table-action']"

function getColumnId<TData>(column: DataTableColumnDef<TData>) {
  return column.id ?? column.accessor ?? ""
}

function DataTable<TData extends Record<string, any>>({
  columns,
  data,
  rowKey,
  onRowClick,
  headerClassName,
  rowClassName,
  isLoading = false,
  loadingContent,
  emptyContent,
  emptyMessage,
  variant = "default",
  columnVisibility,
  rowAction,
  headerAction,
  footer,
  pagination,
  className,
  style,
  ...containerProps
}: DataTableProps<TData>) {
  const isGrid = variant === "grid"
  const visibleColumns = React.useMemo(
    () =>
      columns
        .map((column) => ({ column, id: getColumnId(column) }))
        .filter(({ id }) => columnVisibility?.[id] !== false),
    [columns, columnVisibility]
  )
  const hasActions = rowAction != null || headerAction != null
  const actionIndex = visibleColumns.length
  const lastDataIndex = visibleColumns.length - 1

  const gridTemplateColumns = [
    ...visibleColumns.map(({ column }) => column.width ?? "auto"),
    ...(hasActions ? ["max-content"] : []),
  ].join(" ")

  const stickySides: (DataTableColumnSticky | undefined)[] = [
    ...visibleColumns.map(({ column }) => column.sticky),
    ...(hasActions ? ["right" as const] : []),
  ]
  const hasPinned = stickySides.some(Boolean)
  const hasScrollHints = hasPinned || isGrid
  const { setCellRef: setHeaderCellRef, layout: stickyLayout } =
    useStickyLayout(
      stickySides,
      visibleColumns.map(({ id }) => id).join(",")
    )

  const subgridRow: React.CSSProperties = {
    display: "grid",
    gridTemplateColumns: "subgrid",
    gridColumn: "1 / -1"
  }

  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const { ref: fadeRef, style: fadeStyle } =
    useHorizontalFade<HTMLDivElement>()
  const setScrollElement = React.useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node
      if (!hasScrollHints) {
        fadeRef(node)
      }
    },
    [fadeRef, hasScrollHints]
  )
  const hasEmptyContent =
    !isLoading && data.length === 0 && emptyContent != null
  const {
    containerRef,
    contentRef,
    height: containerHeight,
  } = useAnimatedHeight()

  const [isInitialLoad, setIsInitialLoad] = React.useState(
    isLoading && data.length === 0
  )
  if (isInitialLoad && !isLoading) {
    setIsInitialLoad(false)
  }

  const firstFooterIndex = visibleColumns.findIndex(
    ({ column }) => column.footer != null
  )
  const hasColumnFooters = firstFooterIndex !== -1
  const showFooter =
    data.length > 0 && !isLoading && (footer != null || hasColumnFooters)
  const footerLabelSpan = hasColumnFooters
    ? firstFooterIndex
    : visibleColumns.length
  const firstUnpinnedIndex = stickySides
    .slice(0, footerLabelSpan)
    .findIndex((side) => side !== "left")
  const pinnedFooterSpan =
    firstUnpinnedIndex === -1 ? footerLabelSpan : firstUnpinnedIndex
  const isFooterLabelPinned = pinnedFooterSpan > 0
  const footerLabelCellSpan = isFooterLabelPinned
    ? pinnedFooterSpan
    : footerLabelSpan
  const footerFillerSpan = footerLabelSpan - footerLabelCellSpan

  const getCellProps = (index: number, kind: "head" | "body" | "foot") => {
    const side = stickySides[index]
    const column = visibleColumns[index]?.column

    return {
      className: cn(
        !isGrid && index === 0 && "pl-4",
        !isGrid && !hasActions && index === lastDataIndex && "pr-4",
        isGrid &&
          kind !== "foot" &&
          index < lastDataIndex &&
          !(kind === "head" && !column?.header) &&
          !(kind === "body" && side === "right") &&
          "border-r",
        side && "sticky z-[2] bg-(--data-table-sticky-bg)",
        side &&
          (kind === "body"
            ? isGrid
              ? "[--data-table-sticky-bg:var(--color-background)]"
              : "[--data-table-sticky-bg:var(--data-table-row-bg)]"
            : isGrid
              ? mutedStickyBackground
              : "[--data-table-sticky-bg:var(--color-background)]"),
        side === "left" && !isGrid && kind !== "foot" && stickyGradientLeft,
        side === "right" && !isGrid && kind !== "foot" && stickyGradientRight,
        side === "right" && isGrid && kind !== "foot" && "border-l"
      ),
      style:
        side === "left"
          ? { left: stickyLayout.offsets[index] ?? 0 }
          : side === "right"
            ? { right: stickyLayout.offsets[index] ?? 0 }
            : undefined,
    }
  }

  const rowSurfaceClassName = isGrid
    ? "[--data-table-row-bg:var(--color-background)]"
    : hasPinned
      ? "bg-[color-mix(in_oklab,var(--data-table-row-hover-bg)_calc(var(--data-table-row-hover)*100%),transparent)] [--data-table-row-bg:color-mix(in_oklab,var(--data-table-row-hover-bg)_calc(var(--data-table-row-hover)*100%),var(--color-background))] [transition-property:--data-table-row-hover] duration-150 ease-in-out hover:[--data-table-row-hover:1]"
      : "transition-colors hover:bg-(--data-table-row-hover-bg)"

  const bodyCells = visibleColumns.map(({ column }, colIndex) => {
    const cellProps = getCellProps(colIndex, "body")
    const getClassName = (isLastRow: boolean) =>
      cn(
        "flex items-center p-2 whitespace-nowrap",
        isGrid ? gridCellClassName : cellContentReset,
        isLastRow && colIndex === 0 && "[--table-cell-border-radius:0_0_0_8px]",
        isLastRow &&
          !hasActions &&
          colIndex === lastDataIndex &&
          "[--table-cell-border-radius:0_0_8px_0]",
        colIndex === 0 &&
          "[--data-table-outline-left:0px] [--data-table-edge-left:var(--color-border)]",
        !hasActions &&
          colIndex === lastDataIndex &&
          "[--data-table-outline-right:0px] [--data-table-edge-right:var(--color-border)]",
        isLastRow &&
          "[--data-table-outline-bottom:0px] [--data-table-edge-bottom:var(--color-border)]",
        cellProps.className,
        column.className
      )

    return {
      className: getClassName(false),
      lastRowClassName: getClassName(!showFooter),
      style: cellProps.style,
    }
  })

  const actionCellClassName = cn(
    "sticky right-0 z-[3] flex items-center bg-(--data-table-action-bg)",
    isGrid
      ? "border-l px-2 py-1 [--data-table-action-bg:var(--color-background)]"
      : cn("px-3 [--data-table-action-bg:var(--data-table-row-bg)]", actionMask)
  )

  const table = (
    <div
      ref={containerRef}
      className={cn(
        "relative w-full overflow-hidden rounded-lg text-sm transition-[height] duration-150 ease-in-out",
        dataTableThemeClassName,
        isGrid
          ? "after:pointer-events-none after:absolute after:inset-0 after:z-[3] after:rounded-[inherit] after:border after:border-border"
          : "border",
        hasScrollHints && "isolate",
        (isLoading || hasEmptyContent) && "min-h-[120px]",
        emptyContent != null && data.length === 0 && "min-h-[341px]",
        className
      )}
      style={{ ...style, height: containerHeight }}
      {...containerProps}
    >
      <div
        ref={contentRef}
        className="relative"
      >
        <div
          ref={setScrollElement}
          data-slot="data-table"
          data-variant={variant}
          role="table"
          data-fade-edges-x={hasScrollHints ? undefined : "true"}
          className="grid w-full overflow-x-auto"
          style={
            {
              ...fadeStyle,
              gridTemplateColumns,
            } as React.CSSProperties
          }
        >
          <div
            data-slot="data-table-header"
            role="row"
            className={cn("border-b", isGrid && "bg-muted/50", headerClassName)}
            style={subgridRow}
          >
            {visibleColumns.map(({ column: col, id }, colIndex) => {
              const cellProps = getCellProps(colIndex, "head")

              return (
                <div
                  key={id}
                  ref={(node) => setHeaderCellRef(colIndex, node)}
                  data-slot="data-table-head"
                  role="columnheader"
                  className={cn(
                    "flex h-10 items-center px-2 text-left font-medium whitespace-nowrap text-gray-500",
                    isGrid && "px-4",
                    cellProps.className,
                    col.className
                  )}
                  style={cellProps.style}
                >
                  {col.header}
                </div>
              )
            })}
            {hasActions && (
              <div
                ref={(node) => setHeaderCellRef(actionIndex, node)}
                data-slot="data-table-head"
                role="columnheader"
                className={cn(
                  "sticky right-0 z-[3] flex h-full items-center bg-(--data-table-action-bg)",
                  isGrid
                    ? cn(
                        "border-l px-2 [--data-table-action-bg:color-mix(in_oklab,var(--color-muted)_50%,var(--color-background))]",
                        headerAction == null && "border-l-transparent"
                      )
                    : cn("px-3 [--data-table-action-bg:var(--color-background)]", actionMask)
                )}
              >
                {headerAction}
              </div>
            )}
          </div>

          {data.map((row, rowIndex) => {
            const key = rowKey ? rowKey(row, rowIndex) : rowIndex
            const isLastRow = rowIndex === data.length - 1
            const resolvedRowClassName =
              typeof rowClassName === "function"
                ? rowClassName(row, rowIndex)
                : rowClassName

            return (
              <div
                key={key}
                data-slot="data-table-row"
                role="row"
                className={cn(
                  rowSurfaceClassName,
                  !isLastRow && "border-b",
                  onRowClick && "cursor-pointer",
                  resolvedRowClassName
                )}
                style={subgridRow}
                onClick={
                  onRowClick
                    ? (event) => {
                        const target = event.target as Element

                        if (
                          !event.currentTarget.contains(target) ||
                          target.closest(rowClickIgnoreSelector)
                        ) {
                          return
                        }

                        onRowClick(row, rowIndex)
                      }
                    : undefined
                }
              >
                {visibleColumns.map(({ column: col, id }, colIndex) => {
                  const value = col.accessor ? row[col.accessor] : undefined
                  const bodyCell = bodyCells[colIndex]

                  return (
                    <div
                      key={id}
                      data-slot="data-table-cell"
                      role="cell"
                      className={
                        isLastRow ? bodyCell.lastRowClassName : bodyCell.className
                      }
                      style={bodyCell.style}
                    >
                      {col.cell
                        ? col.cell({
                            value,
                            row,
                            rowIndex,
                            isEditable: col.isEditable === true,
                          })
                        : String(value ?? "")}
                    </div>
                  )
                })}
                {hasActions && (
                  <div
                    data-slot="data-table-action"
                    role="cell"
                    className={actionCellClassName}
                  >
                    {rowAction?.(row, rowIndex)}
                  </div>
                )}
              </div>
            )
          })}

          {showFooter && (
            <div
              data-slot="data-table-footer"
              role="row"
              className={cn("border-t", isGrid && "bg-muted/50")}
              style={subgridRow}
            >
              {footerLabelSpan > 0 && (
                <div
                  data-slot="data-table-footer-cell"
                  role="cell"
                  className={cn(
                    "flex h-10 items-center truncate px-2 pl-4 font-medium text-muted-foreground",
                    !hasActions && footerLabelCellSpan - 1 === lastDataIndex && "pr-4",
                    isGrid && "px-4",
                    cellContentReset,
                    isFooterLabelPinned &&
                      cn(
                        "sticky left-0 z-[2] bg-(--data-table-sticky-bg)",
                        isGrid
                          ? mutedStickyBackground
                          : "[--data-table-sticky-bg:var(--color-background)]"
                      )
                  )}
                  style={{ gridColumn: `span ${footerLabelCellSpan}` }}
                >
                  {footer}
                </div>
              )}
              {footerFillerSpan > 0 && (
                <div
                  data-slot="data-table-footer-cell"
                  role="cell"
                  style={{ gridColumn: `span ${footerFillerSpan}` }}
                />
              )}
              {visibleColumns
                .slice(footerLabelSpan)
                .map(({ column: col, id }, offset) => {
                  const cellProps = getCellProps(footerLabelSpan + offset, "foot")

                  return (
                    <div
                      key={id}
                      data-slot="data-table-footer-cell"
                      role="cell"
                      className={cn(
                        "flex h-10 items-center truncate px-2 font-medium text-muted-foreground",
                        isGrid && "px-4",
                        cellContentReset,
                        cellProps.className,
                        col.className
                      )}
                      style={cellProps.style}
                    >
                      {col.footer}
                    </div>
                  )
                })}
              {hasActions && (
                <div
                  data-slot="data-table-footer-cell"
                  role="cell"
                  className={cn(
                    "sticky right-0 z-[3] bg-(--data-table-action-bg)",
                    isGrid
                      ? "[--data-table-action-bg:color-mix(in_oklab,var(--color-muted)_50%,var(--color-background))]"
                      : cn("[--data-table-action-bg:var(--color-background)]", actionMask)
                  )}
                />
              )}
            </div>
          )}
        </div>
        {!isLoading && data.length === 0 && emptyContent == null && emptyMessage != null && (
          <Empty className="p-3 md:p-3">
            <EmptyHeader>
              <EmptyDescription>{emptyMessage}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>

      {hasScrollHints && (
        <DataTableScrollHints
          containerRef={containerRef}
          scrollRef={scrollRef}
          leftOffset={stickyLayout.leftWidth}
          rightOffset={stickyLayout.rightWidth}
          isDisabled={isLoading || data.length === 0}
          layoutKey={data}
        />
      )}

      {isLoading && (
        <div
          data-slot="data-table-loading"
          className="pointer-events-none absolute inset-x-px bottom-px top-[41px] z-10 grid min-h-20 place-items-center rounded-b-[calc(var(--radius-lg)-1px)] bg-background/80 *:relative! *:inset-auto! *:m-0!"
        >
          {loadingContent ?? (
            <Spinner className="size-5 text-muted-foreground" />
          )}
        </div>
      )}

      {hasEmptyContent && (
        <div
          data-slot="data-table-empty"
          className="pointer-events-none absolute inset-x-0 top-10 z-10 grid min-h-20 place-items-center [&>*]:pointer-events-auto"
        >
          {emptyContent}
        </div>
      )}
    </div>
  )

  if (!pagination) {
    return table
  }

  return (
    <div data-slot="data-table-container" className="flex w-full flex-col gap-4">
      {table}
      {!isInitialLoad && (
        <div className="animate-in fade-in-0 slide-in-from-top-2 duration-200">
          <DataTablePagination {...pagination} />
        </div>
      )}
    </div>
  )
}

export { DataTable, getColumnId }
export type {
  DataTableColumn,
  DataTableColumnDef,
  DataTableCellContext,
  DataTableProps,
  DataTableColumnSticky,
  DataTableColumnVisibility,
  DataTableDisplayColumn,
  DataTableVariant,
}
