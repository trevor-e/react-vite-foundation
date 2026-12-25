/** Reusable auth-page UI on Radix Themes — imported via the `auth-ui` subpath so
 * headless consumers never resolve the (optional) Radix peer dependencies. */
import { EyeClosedIcon, EyeOpenIcon } from '@radix-ui/react-icons'
import { Flex, IconButton, Text, TextField } from '@radix-ui/themes'
import { useId, useState } from 'react'

export interface PasswordFieldProps {
  label: string
  name: string
  autoComplete: 'current-password' | 'new-password'
  value: string
  onChange: (value: string) => void
  required?: boolean
  minLength?: number
  /** Muted helper line under the field; replaced by `error` when one is set. */
  hint?: string
  error?: string | null
}

/** Password input with a show/hide toggle and an optional hint/error line. */
export function PasswordField({
  label,
  name,
  autoComplete,
  value,
  onChange,
  required,
  minLength,
  hint,
  error,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false)
  // Explicit htmlFor/id instead of a wrapping <label>: the toggle button and
  // hint/error line must stay out of the label subtree, or their text bleeds
  // into the field's accessible name.
  const id = useId()
  return (
    <Flex direction="column" gap="1">
      <Text as="label" htmlFor={id} weight="medium" size="2">
        {label}
      </Text>
      <TextField.Root
        id={id}
        type={visible ? 'text' : 'password'}
        name={name}
        autoComplete={autoComplete}
        required={required}
        minLength={minLength}
        value={value}
        color={error ? 'red' : undefined}
        onChange={(e) => onChange(e.target.value)}
      >
        <TextField.Slot side="right">
          <IconButton
            type="button"
            variant="ghost"
            color="gray"
            size="1"
            aria-label={visible ? 'Hide password' : 'Show password'}
            onClick={() => setVisible((v) => !v)}
          >
            {visible ? <EyeOpenIcon /> : <EyeClosedIcon />}
          </IconButton>
        </TextField.Slot>
      </TextField.Root>
      {(error ?? hint) && (
        <Text size="1" color={error ? 'red' : 'gray'}>
          {error ?? hint}
        </Text>
      )}
    </Flex>
  )
}
