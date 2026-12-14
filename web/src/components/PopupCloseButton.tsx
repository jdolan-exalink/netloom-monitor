import { tr } from '../i18n/registry'
import { Icon } from './Icons'

interface PopupCloseButtonProps {
  onClick: () => void
  label?: string
  size?: 'sm' | 'md'
  className?: string
}

/**
 * Unified close (×) button used across every modal, inspector, hover popup and
 * floating menu in MonitorLoom so every popup shares identical aesthetics.
 */
export function PopupCloseButton({
  onClick,
  label,
  size = 'md',
  className = '',
}: PopupCloseButtonProps) {
  const aria = label || tr('Cerrar')
  return (
    <button
      type="button"
      className={`popup-close-btn${size === 'sm' ? ' popup-close-btn--sm' : ''}${className ? ` ${className}` : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      title={aria}
      aria-label={aria}
    >
      <Icon name="close" size={size === 'sm' ? 13 : 16} />
    </button>
  )
}
