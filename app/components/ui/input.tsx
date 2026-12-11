"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Check, Copy } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

const inputVariants = cva(
  "w-full min-w-0 rounded-lg text-sm text-gray-600 caret-blue-500 dark:text-gray-100 shadow-[inset_0_1px_1px_rgb(0_0_0/0.075),inset_0_2px_4px_rgb(0_0_0/0.025),0_0_0_var(--input-ring-size)_var(--input-ring-color)] transition-[--input-border-color,--input-ring-color,--input-ring-size,color,background-color] duration-200 outline-none selection:bg-blue-100 selection:text-inherit file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-white file:bg-[image:linear-gradient(to_bottom,rgb(255_255_255/0.7),rgb(255_255_255/0))] file:bg-blend-screen file:px-3 file:font-medium file:text-secondary-foreground file:shadow-btn-secondary file:inset-shadow-btn-secondary file:transition-colors file:duration-150 hover:file:bg-secondary-hover active:file:bg-secondary-active dark:file:bg-gray-800 dark:file:bg-[image:linear-gradient(to_bottom,rgb(255_255_255/0.06),rgb(255_255_255/0))] dark:file:text-gray-100 dark:file:inset-shadow-[0_0_0_1px_rgb(255_255_255/0.08)] dark:hover:file:bg-secondary-hover dark:active:file:bg-secondary-active placeholder:text-[rgb(175_176_179)] hover:placeholder:text-[rgb(138_140_145)] focus-visible:placeholder:text-[rgb(138_140_145)] focus-visible:bg-white dark:focus-visible:bg-input/30 focus-visible:[--input-border-color:var(--color-blue-500)] focus-visible:[--input-ring-color:rgb(69_117_205/0.15)] focus-visible:[--input-ring-size:3px] dark:focus-visible:[--input-border-color:var(--color-blue-500)] dark:focus-visible:[--input-ring-color:oklch(0.541_0.167_262.9/0.25)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:[--input-border-color:var(--color-destructive)] aria-invalid:[--input-ring-color:oklch(0.469_0.173_10.9/0.2)] aria-invalid:[--input-ring-size:3px] dark:selection:bg-blue-800/50 dark:aria-invalid:[--input-ring-color:oklch(0.469_0.173_10.9/0.4)]",
  {
    variants: {
      inputSize: {
        default: "h-10 px-4 py-0 leading-[16px] file:h-9 file:text-sm",
        sm: "h-8 px-3 py-0 leading-[16px] file:h-7 file:text-sm",
      },
      variant: {
        default: "bg-[rgb(87_90_100/0.04)] inset-shadow-input hover:bg-[rgb(87_90_100/0.06)] hover:[--input-border-color:rgb(43_49_67/0.125)] dark:bg-input/30 dark:[--input-border-color:rgb(255_255_255/0.1)] dark:inset-shadow-[0_0_0_1px_var(--input-border-color)] dark:hover:[--input-border-color:rgb(255_255_255/0.2)]",
        copy: "bg-white inset-shadow-input-copy hover:[--input-border-color:rgb(43_49_67/0.125)] dark:bg-input/30 dark:[--input-border-color:rgb(255_255_255/0.1)] dark:inset-shadow-[0_0_0_1px_var(--input-border-color)] dark:hover:[--input-border-color:rgb(255_255_255/0.2)]",
      },
    },
    defaultVariants: {
      inputSize: "default",
      variant: "default",
    },
  }
)

type InputProps = Omit<React.ComponentProps<"input">, "size"> &
  VariantProps<typeof inputVariants> & {
    /** Native HTML size attribute */
    htmlSize?: number
    /**
     * When true, renders an icon button at the trailing edge of the input that
     * copies the input's current value to the clipboard. The icon flips to a
     * green check briefly to confirm. A "Copy" tooltip appears on hover.
     */
    showCopyButton?: boolean
  }

function Input({
  className,
  type,
  inputSize = "default",
  variant = "default",
  htmlSize,
  onFocus,
  showCopyButton = false,
  ...props
}: InputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null)

  const handleFocus = React.useCallback(
    (e: React.FocusEvent<HTMLInputElement>) => {
      if (variant === "copy") {
        e.currentTarget.select()
      }
      onFocus?.(e)
    },
    [variant, onFocus]
  )

  const inputElement = (
    <input
      ref={inputRef}
      type={type}
      data-slot="input"
      data-size={inputSize}
      data-variant={variant}
      size={htmlSize}
      className={cn(
        inputVariants({ inputSize, variant }),
        type === "file" &&
          "h-auto bg-transparent py-1 text-gray-500 inset-shadow-none shadow-none hover:[--input-border-color:initial] dark:bg-transparent dark:inset-shadow-none",
        showCopyButton && (inputSize === "sm" ? "pr-8" : "pr-9"),
        showCopyButton &&
          "group-hover/input-copy:[--input-border-color:var(--color-gray-300)] dark:group-hover/input-copy:[--input-border-color:rgb(255_255_255/0.2)]",
        !showCopyButton && className
      )}
      onFocus={handleFocus}
      {...props}
    />
  )

  if (!showCopyButton) {
    return inputElement
  }

  return (
    <InputCopyWrapper inputRef={inputRef} inputSize={inputSize} className={className}>
      {inputElement}
    </InputCopyWrapper>
  )
}

/** Adds the copy button to an input, or to a textarea with `multiline` (the button sits by the first line). */
function InputCopyWrapper({
  inputRef,
  inputSize,
  multiline = false,
  className,
  children,
}: {
  inputRef: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>
  inputSize: VariantProps<typeof inputVariants>["inputSize"]
  multiline?: boolean
  className?: string
  children: React.ReactNode
}) {
  const [copied, setCopied] = React.useState(false)
  const [ghostText, setGhostText] = React.useState("")
  const [ghostKey, setGhostKey] = React.useState(0)
  const timeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  React.useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
    }
  }, [])

  const handleCopy = async () => {
    const value = inputRef.current?.value ?? ""
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      // The ghost floats up from the first line only.
      setGhostText(value.split("\n")[0])
      setGhostKey((k) => k + 1)
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
      timeoutRef.current = setTimeout(() => setCopied(false), 1500)
    } catch (err) {
      console.error("Failed to copy to clipboard:", err)
    }
  }

  return (
    <div
      data-slot="input-copy-wrapper"
      className={cn(
        "group/input-copy relative inline-flex w-full items-center",
        className
      )}
    >
      {children}
      {ghostText && (
        <div
          key={ghostKey}
          aria-hidden
          className={cn(
            "pointer-events-none absolute flex overflow-visible",
            multiline ? "top-1.5 items-start" : "inset-y-0 items-center",
            inputSize === "sm" ? "left-2 text-xs" : "left-3 text-sm"
          )}
        >
          <span className="whitespace-pre">
            {Array.from(ghostText).map((char, i) => (
              <motion.span
                key={i}
                initial={{ y: 0, opacity: 0, filter: "blur(0px)", rotate: 0 }}
                animate={{
                  y: -28,
                  opacity: [0, 0.85, 0],
                  filter: "blur(2px)",
                  rotate: -3,
                }}
                transition={{
                  duration: 0.4,
                  delay: i * 0.012,
                  ease: "easeOut",
                  opacity: {
                    duration: 0.4,
                    delay: i * 0.012,
                    times: [0, 0.4, 1],
                    ease: "linear",
                  },
                }}
                style={{ display: "inline-block", whiteSpace: "pre" }}
              >
                {char}
              </motion.span>
            ))}
          </span>
        </div>
      )}
      <div
        className={cn(
          "absolute",
          multiline
            ? inputSize === "sm" ? "top-1" : "top-1.5"
            : "top-1/2 -translate-y-1/2",
          inputSize === "sm" ? "right-1" : "right-1.5"
        )}
      >
        <Button
          type="button"
          variant="muted"
          size="icon-xs"
          aria-label="Copy"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleCopy}
          className={cn(
            "overflow-hidden rounded-[4px] shadow-none hover:shadow-none",
            copied ? "bg-seafoam-50 hover:bg-seafoam-50" : "hover:bg-gray-50"
          )}
        >
          <AnimatePresence mode="wait" initial={false}>
            {copied ? (
              <motion.span
                key="check"
                initial={{ scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.5, opacity: 0 }}
                transition={{ duration: 0.08, ease: "easeOut" }}
                className="flex items-center justify-center"
              >
                <Check className="size-3.5 text-seafoam-700" />
              </motion.span>
            ) : (
              <motion.span
                key="copy"
                initial={{ scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.5, opacity: 0 }}
                transition={{ duration: 0.08, ease: "easeOut" }}
                className="flex items-center justify-center"
              >
                <Copy className="size-3.5" />
              </motion.span>
            )}
          </AnimatePresence>
        </Button>
        <AnimatePresence>
          {copied && (
            <motion.div
              key="copied-label"
              role="status"
              aria-live="polite"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
              className="pointer-events-none absolute bottom-full left-1/2 mb-1 -translate-x-1/2 whitespace-nowrap rounded-lg bg-popover px-2 py-1 text-xs font-medium text-seafoam-700 shadow-md ring-1 ring-black/5 dark:ring-white/15"
            >
              Copied
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}

export { Input, InputCopyWrapper, inputVariants }
export type { InputProps }
