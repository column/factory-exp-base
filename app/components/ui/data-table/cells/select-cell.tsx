"use client"

import * as React from "react"
import { ChevronDownIcon } from "lucide-react"

import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import {
  DataTableCell,
  inlineOutlineClassName,
} from "@/components/ui/data-table/cells/cell"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

type DataTableSelectCellOption = {
  label: React.ReactNode
  value: string
  disabled?: boolean
  description?: React.ReactNode
  trailing?: React.ReactNode
  trailingDescription?: React.ReactNode
} & { [key: `data-${string}`]: string | undefined }

interface DataTableSelectCellProps {
  options: DataTableSelectCellOption[]
  value?: string
  onValueChange?: (value: string) => void
  isEditable?: boolean
  placeholder?: string
  disabled?: boolean
  className?: string
  isSearchable?: boolean
  onSearch?: (query: string) => void
  searchPlaceholder?: string
  emptyMessage?: string
  isLoading?: boolean
  onScrollEnd?: () => void
  displayValue?: React.ReactNode
}

const matchMarkClassName =
  "rounded-[2px] bg-blue-100 text-foreground dark:bg-blue-500/25"

const selectTriggerClassName =
  "relative w-full gap-1 rounded-(--table-cell-border-radius) bg-transparent px-4 py-2 font-normal leading-6 text-foreground shadow-none hover:shadow-none hover:[--input-inline-outline:1] focus-visible:shadow-none focus-visible:ring-0 focus-visible:[--input-inline-outline:1] data-[placeholder]:text-muted-foreground data-[size=default]:h-10 data-[state=open]:[--input-inline-outline:1] disabled:opacity-75 dark:bg-transparent dark:shadow-none dark:hover:shadow-none dark:focus-visible:shadow-none [&_svg]:size-3.5 [&_svg]:text-current [&_svg]:transition-transform data-[state=open]:[&_svg]:rotate-180"

const searchTriggerClassName =
  "relative flex h-10 w-full min-w-0 cursor-pointer items-center justify-between gap-1 rounded-(--table-cell-border-radius) bg-transparent px-4 py-2 text-left text-sm font-normal leading-6 text-foreground outline-none hover:[--input-inline-outline:1] focus-visible:[--input-inline-outline:1] data-[state=open]:[--input-inline-outline:1] disabled:cursor-not-allowed disabled:opacity-75 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:transition-transform data-[state=open]:[&_svg]:rotate-180"

function highlightMatch(label: React.ReactNode, query: string) {
  const trimmed = query.trim()

  if (typeof label !== "string" || !trimmed) {
    return label
  }

  const lowerLabel = label.toLowerCase()
  const lowerQuery = trimmed.toLowerCase()
  const parts: React.ReactNode[] = []
  let cursor = 0

  for (
    let index = lowerLabel.indexOf(lowerQuery);
    index !== -1;
    index = lowerLabel.indexOf(lowerQuery, cursor)
  ) {
    if (index > cursor) {
      parts.push(label.slice(cursor, index))
    }
    parts.push(
      <mark key={index} className={matchMarkClassName}>
        {label.slice(index, index + trimmed.length)}
      </mark>
    )
    cursor = index + trimmed.length
  }

  if (cursor === 0) {
    return label
  }

  if (cursor < label.length) {
    parts.push(label.slice(cursor))
  }

  return parts
}

function DataTableSearchSelect({
  options,
  value,
  onValueChange,
  placeholder,
  disabled,
  className,
  onSearch,
  searchPlaceholder = "Search…",
  emptyMessage = "No results found",
  isLoading = false,
  onScrollEnd,
  displayValue,
}: Omit<DataTableSelectCellProps, "isEditable" | "isSearchable">) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState("")

  const selectedLabel =
    displayValue ?? options.find((option) => option.value === value)?.label
  const visibleOptions = React.useMemo(() => {
    const trimmed = query.trim().toLowerCase()

    if (onSearch || !trimmed) {
      return options
    }

    return options.filter(
      (option) =>
        typeof option.label === "string" &&
        option.label.toLowerCase().includes(trimmed)
    )
  }, [onSearch, options, query])

  const resetQuery = () => {
    if (query !== "") {
      setQuery("")
      onSearch?.("")
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          resetQuery()
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-table-input=""
          disabled={disabled}
          className={cn(
            searchTriggerClassName,
            inlineOutlineClassName,
            className
          )}
        >
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              selectedLabel == null && "text-muted-foreground"
            )}
          >
            {selectedLabel ?? placeholder}
          </span>
          <ChevronDownIcon />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={4}
        className="w-max min-w-(--radix-popover-trigger-width) max-w-[min(32rem,calc(100vw-2rem))] p-0"
      >
        <Command shouldFilter={false} className="bg-transparent">
          <CommandInput
            value={query}
            onValueChange={(next) => {
              setQuery(next)
              onSearch?.(next)
            }}
            placeholder={searchPlaceholder}
          />
          <CommandList
            className="p-1"
            onScroll={(event) => {
              const element = event.currentTarget
              if (
                element.scrollHeight - element.scrollTop - element.clientHeight <
                64
              ) {
                onScrollEnd?.()
              }
            }}
          >
            {visibleOptions.length === 0 && !isLoading && (
              <div className="py-6 text-center text-sm text-muted-foreground">
                {emptyMessage}
              </div>
            )}
            {visibleOptions.map(
              ({
                label,
                value: optionValue,
                disabled: optionDisabled,
                description,
                trailing,
                trailingDescription,
                ...itemProps
              }) => (
                <CommandItem
                  key={optionValue}
                  value={optionValue}
                  disabled={optionDisabled}
                  onSelect={() => {
                    if (optionDisabled) {
                      return
                    }
                    onValueChange?.(optionValue)
                    setOpen(false)
                    resetQuery()
                  }}
                  className="flex items-start gap-3"
                  {...itemProps}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate">
                      {highlightMatch(label, query)}
                    </span>
                    {description != null && (
                      <span className="truncate text-xs font-normal text-muted-foreground">
                        {description}
                      </span>
                    )}
                  </div>
                  {(trailing != null || trailingDescription != null) && (
                    <div className="flex shrink-0 flex-col items-end gap-0.5 pl-6 text-right">
                      {trailing != null && (
                        <span className="whitespace-nowrap">{trailing}</span>
                      )}
                      {trailingDescription != null && (
                        <span className="text-xs font-normal whitespace-nowrap text-muted-foreground">
                          {trailingDescription}
                        </span>
                      )}
                    </div>
                  )}
                </CommandItem>
              )
            )}
            {isLoading && (
              <div className="flex justify-center py-3">
                <Spinner />
              </div>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function DataTableSelectCell({
  options,
  value,
  onValueChange,
  isEditable = false,
  placeholder = "Please select",
  disabled = false,
  className,
  isSearchable = false,
  displayValue,
  ...searchProps
}: DataTableSelectCellProps) {
  if (!isEditable) {
    return (
      <DataTableCell className={className}>
        {displayValue ??
          options.find((option) => option.value === value)?.label}
      </DataTableCell>
    )
  }

  if (isSearchable) {
    return (
      <DataTableSearchSelect
        options={options}
        value={value}
        onValueChange={onValueChange}
        placeholder={placeholder}
        disabled={disabled}
        className={className}
        displayValue={displayValue}
        {...searchProps}
      />
    )
  }

  return (
    <Select
      value={value ?? ""}
      onValueChange={onValueChange}
      disabled={disabled}
    >
      <SelectTrigger
        data-table-input=""
        className={cn(selectTriggerClassName, inlineOutlineClassName, className)}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        <SelectGroup>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              disabled={option.disabled}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

export { DataTableSelectCell }
export type { DataTableSelectCellOption, DataTableSelectCellProps }
