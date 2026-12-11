import { FlagIcon, type FlagIconProps } from "../flag-icon"

export const FlagPE = (props: FlagIconProps) => (
  <FlagIcon {...props}>
    <g clipPath="url(#cfPE_clip0_0_1)">
      <path
        d="M12 24C18.6274 24 24 18.6274 24 12C24 5.37258 18.6274 0 12 0C5.37258 0 0 5.37258 0 12C0 18.6274 5.37258 24 12 24Z"
        fill="#F0F0F0"
      />
      <g>
        <path
          d="M24 12C24 6.84046 20.7435 2.4419 16.1739 0.746429V23.2537C20.7435 21.5581 24 17.1596 24 12Z"
          fill="#D80027"
        />
        <path
          d="M0 12C0 17.1596 3.2565 21.5581 7.82611 23.2536V0.746429C3.2565 2.4419 0 6.84046 0 12Z"
          fill="#D80027"
        />
      </g>
    </g>
    <defs>
      <clipPath id="cfPE_clip0_0_1">
        <rect width="24" height="24" fill="white" />
      </clipPath>
    </defs>
  </FlagIcon>
)
