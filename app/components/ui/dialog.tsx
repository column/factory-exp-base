import * as React from "react"
import { XIcon } from "lucide-react"
import {
  Dialog as DialogPrimitive,
  DialogTrigger as DialogTriggerPrimitive,
  DialogPortal as DialogPortalPrimitive,
  DialogOverlay as DialogOverlayPrimitive,
  DialogContent as DialogContentPrimitive,
  DialogClose as DialogClosePrimitive,
  DialogTitle as DialogTitlePrimitive,
  DialogDescription as DialogDescriptionPrimitive,
} from "@/components/animate-ui/primitives/radix/dialog"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive>) {
  return <DialogPrimitive {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogTriggerPrimitive>) {
  return <DialogTriggerPrimitive data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPortalPrimitive>) {
  return <DialogPortalPrimitive data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogClosePrimitive>) {
  return <DialogClosePrimitive data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogOverlayPrimitive>) {
  return (
    <DialogOverlayPrimitive
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/50",
        className
      )}
      {...props}
    />
  )
}

// Shared card styling for both the default (fixed, viewport-centered) and the overlayScroll
// (in-flow inside a scrollable, top-anchored overlay) layouts.
const dialogCardClassName =
  "z-50 grid w-full max-w-[calc(100%-2rem)] gap-4 rounded-lg bg-background p-6 shadow-lg ring-1 ring-black/5 duration-200 outline-none dark:ring-white/15 dark:shadow-[0_8px_20px_-4px_rgb(0_0_0/0.5),0_4px_8px_-2px_rgb(0_0_0/0.4)] sm:max-w-lg"

function DialogContent({
  className,
  children,
  showCloseButton = true,
  overlayScroll = false,
  ...props
}: React.ComponentProps<typeof DialogContentPrimitive> & {
  showCloseButton?: boolean
  // When true the dialog is placed in-flow inside a full-viewport scroll container, anchored to
  // the top. Taller-than-viewport dialogs scroll the backdrop instead of the card itself and never
  // crop at the top. Defaults to the fixed, viewport-centered layout.
  overlayScroll?: boolean
}) {
  const closeButton = showCloseButton && (
    <DialogClosePrimitive
      data-slot="dialog-close"
      className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
    >
      <XIcon />
      <span className="sr-only">Close</span>
    </DialogClosePrimitive>
  )

  if (overlayScroll) {
    return (
      <OverlayScrollDialogContent className={className} closeButton={closeButton} {...props}>
        {children}
      </OverlayScrollDialogContent>
    )
  }

  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogContentPrimitive
        data-slot="dialog-content"
        className={cn(
          "fixed top-[50%] left-[50%] translate-x-[-50%] translate-y-[-50%]",
          dialogCardClassName,
          className
        )}
        {...props}
      >
        {children}
        {closeButton}
      </DialogContentPrimitive>
    </DialogPortal>
  )
}

// The overlayScroll layout makes the overlay itself the scroll container and nests the card inside
// it. Because the card is a child of the backdrop, it always paints above it (no z-index race), and
// the backdrop scrolls when the card is taller than the viewport. The inner `min-h-full items-center`
// wrapper vertically centers the card when it fits and, when it's taller than the viewport, lets it
// grow from the top so the whole card stays reachable (never cropped at the top). The overlay is
// gated by the open state (AnimatePresence), so nothing lingers to block the app when closed.
function OverlayScrollDialogContent({
  className,
  children,
  closeButton,
  ...props
}: React.ComponentProps<typeof DialogContentPrimitive> & {
  closeButton?: React.ReactNode
}) {
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay className="overflow-y-auto">
        <div className="flex min-h-full items-center justify-center p-4 sm:p-6">
          <DialogContentPrimitive
            data-slot="dialog-content"
            className={cn("relative", dialogCardClassName, className)}
            {...props}
          >
            {children}
            {closeButton}
          </DialogContentPrimitive>
        </div>
      </DialogOverlay>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogClosePrimitive asChild>
          <Button variant="muted">Close</Button>
        </DialogClosePrimitive>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogTitlePrimitive>) {
  return (
    <DialogTitlePrimitive
      data-slot="dialog-title"
      className={cn("text-base leading-5 font-medium", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogDescriptionPrimitive>) {
  return (
    <DialogDescriptionPrimitive
      data-slot="dialog-description"
      className={cn("text-sm leading-5 text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
