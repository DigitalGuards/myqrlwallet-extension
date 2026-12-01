import { cn } from "@/utilities/stylingUtil";
import { cva } from "class-variance-authority";

export type StatusDotState = "on" | "off" | "loading";

/**
 * The connection indicator next to the chain and dApp icons.
 *
 * It is a plain element. A Card brings the surface border and shadow with it,
 * and in the light theme that border is a grey rim drawn over the color: it
 * left 10 of the 12 pixels (6 of 8 in the header) for the state.
 *
 * "on" uses the indicator tokens. The light theme's --constructive is a deep
 * green chosen to carry white button labels, and at this size it reads as a
 * dark dot. --status-on is the bright green of the dark theme in both themes,
 * and --status-on-edge is a one pixel inner edge that keeps the dot defined
 * on a light ground (3:1 and more against the card, the page and the badge's
 * hover and active fills). The dark theme sets the edge to the fill color,
 * so nothing is drawn there.
 *
 * The three states are exclusive: one color per state.
 *
 * The colors are the state, so forced colors (Windows High Contrast) leave
 * this element alone. That mode replaces backgrounds and removes shadows,
 * and a dot made of nothing else would vanish.
 *
 * The two resting states also differ in shape: a connection is a filled dot
 * and a missing one is an open ring. The state then reads without the hue,
 * which a red-green color deficiency or a greyscale display takes away.
 */
const statusDotClasses = cva(
  "block shrink-0 rounded-full forced-color-adjust-none",
  {
    variants: {
      state: {
        on: "bg-status-on shadow-[inset_0_0_0_1px_hsl(var(--status-on-edge))]",
        off: "border-2 border-destructive",
        loading: "animate-ping bg-secondary",
      },
      size: {
        sm: "h-2 w-2",
        md: "h-3 w-3",
      },
    },
    defaultVariants: {
      size: "md",
    },
  },
);

/**
 * The state of a connection that may still be starting. Loading wins: until
 * the first answer there is nothing to report as connected or not.
 */
export const connectionState = (
  isConnected: boolean,
  isLoading = false,
): StatusDotState => {
  if (isLoading) return "loading";
  return isConnected ? "on" : "off";
};

type StatusDotProps = {
  state: StatusDotState;
  size?: "sm" | "md";
  className?: string;
};

/**
 * Decorative: every place that shows it also carries the state in words or
 * opens the screen that does, so it is hidden from assistive technology as
 * the element it replaces was.
 */
const StatusDot = ({ state, size, className }: StatusDotProps) => (
  <span
    aria-hidden="true"
    data-status={state}
    className={cn(statusDotClasses({ state, size }), className)}
  />
);

export default StatusDot;
