import { FlagIcon, type FlagIconProps } from "../flag-icon"

export const FlagCI = (props: FlagIconProps) => (
  <FlagIcon {...props}>
    <g clipPath="url(#cfCI_clip0_0_1)">
      <path
        d="M12 24C13.4678 24 14.8739 23.736 16.1739 23.2536L16.6956 12L16.1739 0.746391C14.8739 0.264047 13.4678 0 12 0C10.5321 0 9.12602 0.264047 7.82609 0.746391L7.30432 12L7.82604 23.2536C9.12602 23.736 10.5321 24 12 24Z"
        fill="#F0F0F0"
      />
      <path
        d="M0 12C0 17.1596 3.2565 21.5581 7.82611 23.2536V0.746399C3.2565 2.44191 0 6.84043 0 12Z"
        fill="#FF9811"
      />
      <path
        d="M16.1739 0.746399V23.2537C20.7435 21.5581 24 17.1596 24 12C24 6.84043 20.7435 2.44191 16.1739 0.746399Z"
        fill="#6DA544"
      />
    </g>
    <defs>
      <clipPath id="cfCI_clip0_0_1">
        <rect width="24" height="24" fill="white" />
      </clipPath>
    </defs>
  </FlagIcon>
)
