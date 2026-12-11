"use client"

import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { Check, ChevronDown, LoaderCircle } from "lucide-react"

import { cn } from "@/lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { Switch } from "@/components/ui/switch"

/* -----------------------------------------------------------------
 * Types
 * ----------------------------------------------------------------- */

type PlatformSwitcherItem = {
  /** Unique identifier. Falls back to `name` if not provided. */
  id?: string
  /** Display name */
  name: string
  /** Secondary text (e.g. role) */
  description?: string
  /** Whether this is an invitation (shows accept/reject buttons) */
  isInvite?: boolean
}

function getItemId(item: PlatformSwitcherItem): string {
  return item.id ?? item.name
}

/* -----------------------------------------------------------------
 * PlatformSwitcher
 * ----------------------------------------------------------------- */

type PlatformSwitcherProps<T extends PlatformSwitcherItem> = {
  /** List of available platforms */
  platforms: T[]
  /** Currently active platform (by id) */
  value: string
  /** Called when the user selects a different platform */
  onValueChange: (id: string) => void

  /** Optional live/sandbox toggle */
  isLive?: boolean
  /** Called when the user toggles live/sandbox */
  onLiveChange?: (isLive: boolean) => void
  /** Labels for the live/sandbox states. Defaults to "Live" / "Sandbox". */
  liveLabels?: { live: string; sandbox: string }

  /** Renders the icon/indicator shown in the trigger and each dropdown item.
   *  Receives the platform and whether it's the active one. */
  renderIcon?: (platform: T, isActive: boolean) => React.ReactNode
  /** Label shown above the platform list in the dropdown */
  groupLabel?: string
  /** Additional className for the trigger button */
  className?: string
  /** Called when the user accepts an invitation */
  onAcceptInvite?: (id: string) => void
  /** Whether the platform is currently switching (shows loading state) */
  isLoading?: boolean
}

function PlatformSwitcher<T extends PlatformSwitcherItem>({
  platforms,
  value,
  onValueChange,
  isLive,
  onLiveChange,
  liveLabels = { live: "Live", sandbox: "Sandbox" },
  renderIcon,
  groupLabel = "Platforms",
  className,
  onAcceptInvite,
  isLoading = false,
}: PlatformSwitcherProps<T>) {
  const { isMobile } = useSidebar()
  const [isOpen, setIsOpen] = React.useState(false)
  const activePlatform = React.useMemo(
    () => platforms.find((p) => getItemId(p) === value) ?? platforms[0],
    [platforms, value]
  )
  const hasToggle = isLive !== undefined && onLiveChange !== undefined

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              className={cn(
                "h-auto gap-2 overflow-hidden rounded-lg border border-gray-200 shadow-none hover:bg-gray-50 hover:border-gray-300 data-[state=open]:bg-gray-50 dark:border-white/10 dark:hover:bg-white/[0.06] dark:hover:border-white/[0.15] dark:data-[state=open]:bg-white/[0.06] focus-visible:ring-0 focus-visible:bg-gray-50 focus-visible:border-gray-300 dark:focus-visible:bg-white/[0.06] dark:focus-visible:border-white/[0.15]",
                className,
              )}
            >
              <div className="flex size-[18px] shrink-0 items-center justify-center">
                {isLoading ? (
                  <LoaderCircle className="size-4 animate-spin text-gray-500" />
                ) : (
                  renderIcon?.(activePlatform, true)
                )}
              </div>
              <div className="grid flex-1 gap-px text-left text-sm leading-tight">
                <span className="relative overflow-hidden truncate font-medium text-gray-600 dark:text-sidebar-foreground/80">
                  <AnimatePresence initial={false}>
                    <motion.span
                      key={activePlatform.name}
                      initial={{ opacity: 0, x: -8 }}
                      animate={{ opacity: isLoading ? 0.4 : 1, x: 0 }}
                      exit={{ opacity: 0, x: 8, position: "absolute" }}
                      transition={{ duration: 0.12, ease: "easeOut" }}
                      className="block truncate"
                    >
                      {activePlatform.name}
                    </motion.span>
                  </AnimatePresence>
                </span>
              </div>
              <ChevronDown
                data-slot="dropdown-chevron"
                className={cn(
                  "size-4 shrink-0 transition-transform duration-200 ease-out",
                  isOpen && "rotate-180",
                )}
              />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="min-w-72 max-w-md rounded-lg"
            side="bottom"
            align="start"
            sideOffset={4}
          >
            {hasToggle && (
              <>
                <button
                  type="button"
                  onClick={() => onLiveChange?.(!isLive)}
                  className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 transition-colors duration-150 hover:bg-gray-50 dark:hover:bg-white/[0.06]"
                >
                  <span className="relative overflow-hidden text-sm font-medium">
                    <AnimatePresence initial={false}>
                      <motion.span
                        key={isLive ? "live" : "sandbox"}
                        initial={{ opacity: 0, x: -8 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 8, position: "absolute" }}
                        transition={{ duration: 0.12, ease: "easeOut" }}
                        className="block"
                      >
                        {isLive ? liveLabels.live : liveLabels.sandbox}
                      </motion.span>
                    </AnimatePresence>
                  </span>
                  <Switch
                    checked={isLive}
                    tabIndex={-1}
                    className={cn(
                      "pointer-events-none",
                      "data-[state=unchecked]:bg-[oklch(0.750_0.155_40.5)]",
                      "data-[state=checked]:bg-[oklch(0.695_0.119_165.5)]",
                      "data-[state=checked]:border-[oklch(0.595_0.119_165.5)]",
                    )}
                  />
                </button>
                <DropdownMenuSeparator />
              </>
            )}
            {platforms.some((p) => p.isInvite) && (
              <>
                <DropdownMenuLabel className="text-xs text-muted-foreground">
                  Invitations
                </DropdownMenuLabel>
                <div className="flex flex-col gap-1 mb-2">
                  {platforms
                    .filter((p) => p.isInvite === true)
                    .map((platform) => {
                      const itemId = getItemId(platform)
                      return (
                        <div
                          key={itemId}
                          className="flex flex-col gap-2 rounded-md p-3 hover:bg-gray-50 dark:hover:bg-white/[0.06]"
                        >
                          <div className="flex items-center gap-2">
                            <div className="grid flex-1 text-left text-sm leading-tight">
                              <span className="font-medium">
                                {platform.name}
                              </span>
                              {platform.description && (
                                <span className="text-xs font-normal text-muted-foreground">
                                  {platform.description}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                onAcceptInvite?.(itemId)
                              }}
                              className="ml-auto inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md bg-white bg-[image:linear-gradient(to_bottom,rgb(255_255_255/0.7),rgb(255_255_255/0))] bg-blend-screen text-secondary-foreground shadow-btn-secondary inset-shadow-btn-secondary hover:bg-secondary-hover active:bg-secondary-active dark:bg-gray-800 dark:bg-[image:linear-gradient(to_bottom,rgb(255_255_255/0.06),rgb(255_255_255/0))] dark:text-gray-100 dark:inset-shadow-[0_0_0_1px_rgb(255_255_255/0.08)] dark:hover:bg-secondary-hover dark:active:bg-secondary-active px-3 py-1.5 text-xs font-medium transition-all"
                            >
                              Accept
                            </button>
                          </div>
                        </div>
                      )
                    })}
                </div>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {groupLabel}
            </DropdownMenuLabel>
            <div className="flex flex-col gap-px">
              {platforms
                .filter((p) => !p.isInvite)
                .map((platform) => {
                  const itemId = getItemId(platform)
                  const isActive = itemId === getItemId(activePlatform)

                  return (
                    <DropdownMenuItem
                      key={itemId}
                      onClick={() => onValueChange(itemId)}
                      className={cn(
                        "gap-2 p-2",
                        isActive && "bg-gray-50 dark:bg-white/[0.06]",
                      )}
                    >
                      <div className="grid flex-1 text-left text-sm leading-tight">
                        <span className="font-medium">
                          {platform.name}
                        </span>
                        {platform.description && (
                          <span className="text-xs font-normal text-muted-foreground">
                            {platform.description}
                          </span>
                        )}
                      </div>
                      <Check className={cn("ml-auto size-4 shrink-0 box-content pl-4", !isActive && "invisible")} />
                    </DropdownMenuItem>
                  )
                })}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

export { PlatformSwitcher }
export type { PlatformSwitcherItem, PlatformSwitcherProps }
