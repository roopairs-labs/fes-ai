"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import { cn } from "@/lib/utils"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogContent({
  className,
  children,
  keepMounted,
  dim = true,
  backdropClassName,
  onKeyUp,
  ...props
}: DialogPrimitive.Popup.Props & {
  /* Keeps the portal in the DOM while closed — heavyweight popups (the
     search palette) pre-mount their contents so opening is just the
     entrance animation. */
  keepMounted?: boolean
  /* Skip the dimming backdrop for popups that should feel menu-light
     (pair with modal="trap-focus" on the root so page scroll stays free). */
  dim?: boolean
  /* Extra classes for the dimming backdrop — e.g. backdrop-blur-xs for a
     frosted scrim (the external-link gate). */
  backdropClassName?: string
}) {
  return (
    <DialogPortal keepMounted={keepMounted}>
      {dim && (
        <DialogPrimitive.Backdrop
          data-slot="dialog-backdrop"
          /* A press beside the popup would move the focus to the page behind
             it, also when the dialog stays open to keep what was typed. The
             click still arrives, and closes the ones that close on it. */
          onMouseDown={(event) => event.preventDefault()}
          className={cn(
            "fixed inset-0 z-50 bg-black/40 duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
            backdropClassName,
          )}
        />
      )}
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          /* A field that gets the focus scrolls clear of DialogStickyFooter. */
          "has-data-[slot=dialog-sticky-footer]:scroll-pb-20",
          "raised fixed top-[22vh] left-1/2 z-50 w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 rounded-xl bg-popover p-4 text-popover-foreground ring-1 ring-border duration-150 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        onKeyUp={(event) => {
          onKeyUp?.(event)
          if (event.key === "Tab") scrollClearOfStickyFooter(event.currentTarget, event.target)
        }}
        {...props}
      >
        {children}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

/* WebKit leaves a field that Tab reached where it is when it's inside the
   window, also when the sticky footer is on top of it. */
function scrollClearOfStickyFooter(popup: Element, field: EventTarget) {
  const footer = popup.querySelector("[data-slot=dialog-sticky-footer]")
  if (field instanceof Element && footer && !footer.contains(field)) {
    field.scrollIntoView({ block: "nearest" })
  }
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1", className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex justify-end gap-2 pt-4", className)}
      {...props}
    />
  )
}

/** The buttons of a form that can be taller than its window. They stay in view
 *  while the fields scroll, so there's always a way out. */
function DialogStickyFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-sticky-footer"
      className={cn(
        "sticky -bottom-4 z-10 -mx-4 -mb-4 flex items-center justify-end gap-2 border-t border-border bg-popover px-4 py-3",
        className,
      )}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-sm leading-none font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogTrigger,
  DialogPortal,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogStickyFooter,
  DialogTitle,
  DialogDescription,
}
