import { FlagIcon, type FlagIconProps } from "../flag-icon"

export const FlagLV = (props: FlagIconProps) => (
  <FlagIcon {...props}>
    <g clipPath="url(#cfLV_clip0_0_1)">
      <path
        d="M12 24C18.6274 24 24 18.6274 24 12C24 5.37258 18.6274 0 12 0C5.37258 0 0 5.37258 0 12C0 18.6274 5.37258 24 12 24Z"
        fill="#F0F0F0"
      />
      <g>
        <path
          d="M12 0C6.45567 0 1.79039 3.76036 0.413391 8.86955H23.5867C22.2096 3.76036 17.5443 0 12 0Z"
          fill="#A2001D"
        />
        <path
          d="M12 24C17.5443 24 22.2096 20.2396 23.5866 15.1304H0.413391C1.79039 20.2396 6.45567 24 12 24Z"
          fill="#A2001D"
        />
      </g>
    </g>
    <defs>
      <clipPath id="cfLV_clip0_0_1">
        <rect width="24" height="24" fill="white" />
      </clipPath>
    </defs>
  </FlagIcon>
)
