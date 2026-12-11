import { FlagIcon, type FlagIconProps } from "../flag-icon"

export const FlagNG = (props: FlagIconProps) => (
  <FlagIcon {...props}>
    <g clipPath="url(#cfNG_clip0_0_1)">
      <path
        d="M12 24C18.6274 24 24 18.6274 24 12C24 5.37258 18.6274 0 12 0C5.37258 0 0 5.37258 0 12C0 18.6274 5.37258 24 12 24Z"
        fill="#F0F0F0"
      />
      <g>
        <path
          d="M0 12C0 17.1596 3.2565 21.5581 7.82611 23.2537V0.746445C3.2565 2.44191 0 6.84048 0 12Z"
          fill="#6DA544"
        />
        <path
          d="M24 12C24 6.84048 20.7435 2.44191 16.1739 0.746445V23.2537C20.7435 21.5581 24 17.1596 24 12Z"
          fill="#6DA544"
        />
      </g>
    </g>
    <defs>
      <clipPath id="cfNG_clip0_0_1">
        <rect width="24" height="24" fill="white" />
      </clipPath>
    </defs>
  </FlagIcon>
)
