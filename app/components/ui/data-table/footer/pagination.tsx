"use client"

import * as React from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"

const DEFAULT_PAGE_SIZE_OPTIONS = [5, 10, 15, 20, 25, 50]

const navButtonClassName =
  "size-7 rounded-[5px] bg-muted p-1.5 text-foreground enabled:hover:bg-border/60 disabled:bg-transparent disabled:text-muted-foreground disabled:opacity-100 [&_svg:not([class*='size-'])]:size-3"

const pageButtonClassName =
  "size-7 rounded-[5px] bg-transparent p-0 text-[11px] font-bold text-muted-foreground hover:bg-border/60 hover:text-foreground"

interface DataTablePaginationProps
  extends Omit<React.ComponentProps<"div">, "children"> {
  pageIndex: number
  pageSize: number
  hasNext: boolean
  hasPrevious: boolean
  onNext: () => void
  onPrevious: () => void
  onPageSizeChange?: (pageSize: number) => void
  pageSizeOptions?: number[]
}

function DataTablePagination({
  pageIndex,
  pageSize,
  hasNext,
  hasPrevious,
  onNext,
  onPrevious,
  onPageSizeChange,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  className,
  ...props
}: DataTablePaginationProps) {
  const sizes = React.useMemo(
    () =>
      Array.from(new Set([...pageSizeOptions, pageSize])).sort((a, b) => a - b),
    [pageSizeOptions, pageSize]
  )

  return (
    <div
      data-slot="data-table-pagination"
      className={cn("flex justify-between", className)}
      {...props}
    >
      {onPageSizeChange && (
        <Select
          value={String(pageSize)}
          onValueChange={(value) => onPageSizeChange(Number(value))}
        >
          <SelectTrigger
            aria-label="Rows per page"
            className="gap-2 bg-transparent p-0 text-xs text-foreground shadow-none hover:shadow-none focus-visible:shadow-none data-[size=default]:h-auto dark:bg-transparent dark:shadow-none dark:hover:shadow-none [&_svg]:-ml-1 [&_svg]:size-4 [&_svg]:text-current [&_svg]:transition-transform data-[state=open]:[&_svg]:rotate-180"
          >
            <span className="min-w-3 rounded-lg bg-muted p-1.5 text-center leading-3">
              <SelectValue />
            </span>
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            <SelectGroup>
              {sizes.map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {size}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
      <Pagination className="mx-0 w-auto">
        <PaginationContent className="gap-3">
          <PaginationItem>
            <Button
              type="button"
              variant={null}
              size={null}
              aria-label="Go to previous page"
              disabled={!hasPrevious}
              onClick={onPrevious}
              className={navButtonClassName}
            >
              <ChevronLeftIcon />
            </Button>
          </PaginationItem>
          {hasPrevious && (
            <PaginationItem>
              <Button
                type="button"
                variant={null}
                size={null}
                onClick={onPrevious}
                className={pageButtonClassName}
              >
                {pageIndex}
              </Button>
            </PaginationItem>
          )}
          <PaginationItem>
            <span
              aria-current="page"
              className="flex size-7 items-center justify-center rounded-[5px] bg-primary text-[11px] font-bold text-primary-foreground"
            >
              {pageIndex + 1}
            </span>
          </PaginationItem>
          {hasNext && (
            <PaginationItem>
              <Button
                type="button"
                variant={null}
                size={null}
                onClick={onNext}
                className={pageButtonClassName}
              >
                {pageIndex + 2}
              </Button>
            </PaginationItem>
          )}
          <PaginationItem>
            <Button
              type="button"
              variant={null}
              size={null}
              aria-label="Go to next page"
              disabled={!hasNext}
              onClick={onNext}
              className={navButtonClassName}
            >
              <ChevronRightIcon />
            </Button>
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  )
}

export { DataTablePagination }
export type { DataTablePaginationProps }
