import { FlagIcon, type FlagIconProps } from "../flag-icon"

export const FlagMC = (props: FlagIconProps) => (
  <FlagIcon {...props}>
    <g clipPath="url(#cfMC_clip0_0_1)">
      <path
        d="M12 24C18.6274 24 24 18.6274 24 12C24 5.37258 18.6274 0 12 0C5.37258 0 0 5.37258 0 12C0 18.6274 5.37258 24 12 24Z"
        fill="#F0F0F0"
      />
      <path
        d="M0 12C0 5.37262 5.37262 0 12 0C18.6274 0 24 5.37262 24 12"
        fill="#D80027"
      />
    </g>
    <defs>
      <clipPath id="cfMC_clip0_0_1">
        <rect width="24" height="24" fill="white" />
      </clipPath>
    </defs>
  </FlagIcon>
)
