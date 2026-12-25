import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Info,
  Loader2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '../lib/cn';

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'lime' | 'outline';
export type ButtonSize = 'sm' | 'md' | 'lg';

const BUTTON_BASE =
  'inline-flex select-none items-center justify-center gap-2 rounded-full font-semibold transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pine focus-visible:ring-offset-2 focus-visible:ring-offset-cream disabled:pointer-events-none disabled:opacity-55 active:scale-[0.98]';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-pine text-cream shadow-[0_10px_24px_-12px_rgba(14,90,67,0.8)] hover:bg-pine-dark hover:shadow-[0_14px_30px_-12px_rgba(14,90,67,0.85)]',
  secondary:
    'border border-ink/15 bg-white text-ink shadow-sm hover:border-ink/30 hover:bg-cream',
  ghost: 'text-ink hover:bg-ink/[0.06]',
  danger: 'bg-coral text-white shadow-[0_10px_24px_-12px_rgba(232,103,76,0.75)] hover:bg-[#d5583e]',
  lime: 'bg-lime text-ink shadow-[0_10px_24px_-14px_rgba(187,221,78,0.9)] hover:bg-lime-dark',
  outline: 'border border-pine/25 bg-transparent text-pine hover:border-pine/45 hover:bg-mint-100/60',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'h-9 px-3.5 text-xs',
  md: 'h-11 px-5 text-sm',
  lg: 'h-12 px-6 text-[15px]',
};

export function buttonClasses(
  variant: ButtonVariant = 'primary',
  size: ButtonSize = 'md',
  fullWidth = false,
): string {
  return cn(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], fullWidth && 'w-full');
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: LucideIcon;
  rightIcon?: LucideIcon;
  fullWidth?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    variant = 'primary',
    size = 'md',
    loading = false,
    leftIcon: LeftIcon,
    rightIcon: RightIcon,
    fullWidth = false,
    type = 'button',
    disabled,
    children,
    ...props
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonClasses(variant, size, fullWidth), className)}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      ) : LeftIcon ? (
        <LeftIcon className="h-4 w-4" aria-hidden="true" />
      ) : null}
      {children}
      {!loading && RightIcon ? <RightIcon className="h-4 w-4" aria-hidden="true" /> : null}
    </button>
  );
});

/* ------------------------------------------------------------------ */
/* Form fields                                                         */
/* ------------------------------------------------------------------ */

export const inputClass =
  'block w-full rounded-2xl border border-ink/15 bg-white px-4 py-3 text-sm text-ink shadow-sm transition placeholder:text-ink-muted/50 focus:border-pine focus:outline-none focus:ring-4 focus:ring-pine/10 disabled:cursor-not-allowed disabled:bg-cream-dark disabled:text-ink-muted';

interface FieldProps {
  label?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
  className?: string;
  children: ReactNode;
}

export function Field({ label, htmlFor, hint, error, optional, className, children }: FieldProps) {
  return (
    <div className={cn('space-y-1.5', className)}>
      {label ? (
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={htmlFor} className="text-[13px] font-semibold text-ink">
            {label}
          </label>
          {optional ? (
            <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted/70">
              Optional
            </span>
          ) : null}
        </div>
      ) : null}
      {children}
      {error ? (
        <p className="flex items-start gap-1.5 text-xs font-medium text-coral">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p className="text-xs leading-5 text-ink-muted">{hint}</p>
      ) : null}
    </div>
  );
}

interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { className, invalid, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cn(inputClass, invalid && 'border-coral/70 focus:border-coral focus:ring-coral/10', className)}
      aria-invalid={invalid || undefined}
      {...props}
    />
  );
});

interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { className, invalid, ...props },
  ref,
) {
  return (
    <textarea
      ref={ref}
      className={cn(
        inputClass,
        'min-h-[96px] resize-y leading-6',
        invalid && 'border-coral/70 focus:border-coral focus:ring-coral/10',
        className,
      )}
      aria-invalid={invalid || undefined}
      {...props}
    />
  );
});

interface SelectInputProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
}

export const SelectInput = forwardRef<HTMLSelectElement, SelectInputProps>(function SelectInput(
  { className, invalid, children, ...props },
  ref,
) {
  return (
    <select
      ref={ref}
      className={cn(inputClass, 'appearance-none pr-10', invalid && 'border-coral/70', className)}
      aria-invalid={invalid || undefined}
      {...props}
    >
      {children}
    </select>
  );
});

/* ------------------------------------------------------------------ */
/* Toggle                                                              */
/* ------------------------------------------------------------------ */

interface ToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function Toggle({ checked, onChange, label, description, disabled, className }: ToggleProps) {
  const id = useId();
  return (
    <div className={cn('flex items-start justify-between gap-4', className)}>
      <div className="min-w-0">
        <label htmlFor={id} className="block cursor-pointer text-[13px] font-semibold text-ink">
          {label}
        </label>
        {description ? (
          <p id={`${id}-description`} className="mt-0.5 text-xs leading-5 text-ink-muted">
            {description}
          </p>
        ) : null}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={description ? `${id}-description` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-transparent transition-colors before:absolute before:-inset-2 before:content-[""] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pine focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
          checked ? 'bg-pine' : 'bg-ink/20',
        )}
      >
        <span
          className={cn(
            'inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform',
            checked ? 'translate-x-[22px]' : 'translate-x-0.5',
          )}
        />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Badge / spinner / misc                                              */
/* ------------------------------------------------------------------ */

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'lime';

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: 'border-ink/10 bg-ink/[0.04] text-ink-soft',
  success: 'border-pine/15 bg-mint-100 text-pine',
  warning: 'border-amber/30 bg-amber-soft text-[#8A5B0A]',
  danger: 'border-coral/20 bg-coral-soft text-[#A83A24]',
  info: 'border-[#2C6E8A]/15 bg-sky-soft text-[#245E76]',
  lime: 'border-lime-dark/40 bg-lime/35 text-ink',
};

interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
  dot?: boolean;
}

export function Badge({ tone = 'neutral', children, className, dot }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold leading-none',
        BADGE_TONES[tone],
        className,
      )}
    >
      {dot ? <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-5 w-5 animate-spin text-pine', className)} aria-hidden="true" />;
}

export function LoadingPanel({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-3xl border border-ink/10 bg-white/60 p-8 text-center">
      <Spinner className="h-6 w-6" />
      <p className="text-sm font-medium text-ink-muted">{label}</p>
    </div>
  );
}

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon: Icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center rounded-3xl border border-dashed border-ink/15 bg-white/60 px-5 py-9 text-center sm:px-6 sm:py-14',
        className,
      )}
    >
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-mint-100 text-pine">
        <Icon className="h-6 w-6" aria-hidden="true" />
      </div>
      <h3 className="mt-4 font-display text-lg font-bold text-ink">{title}</h3>
      <p className="mt-1.5 max-w-sm text-sm leading-6 text-ink-muted">{description}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */

const MODAL_SIZES = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-3xl',
  xl: 'max-w-5xl',
} as const;

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: keyof typeof MODAL_SIZES;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  hideHeader?: boolean;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  closeOnBackdrop = true,
  closeOnEscape = true,
  hideHeader = false,
}: ModalProps) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const closeOnEscapeRef = useRef(closeOnEscape);
  const closeOnBackdropRef = useRef(closeOnBackdrop);

  useEffect(() => {
    onCloseRef.current = onClose;
    closeOnEscapeRef.current = closeOnEscape;
    closeOnBackdropRef.current = closeOnBackdrop;
  }, [onClose, closeOnEscape, closeOnBackdrop]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && closeOnEscapeRef.current) onCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown);

    const timer = window.setTimeout(() => panelRef.current?.focus(), 30);

    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(timer);
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center overflow-y-auto bg-ink/45 p-0 backdrop-blur-[3px] animate-fade-in sm:items-center sm:p-6"
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={hideHeader ? undefined : titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          'flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-t-[28px] border border-ink/10 bg-cream shadow-lift outline-none animate-fade-up sm:max-h-[90vh] sm:rounded-4xl',
          MODAL_SIZES[size],
        )}
      >
        {!hideHeader ? (
          <div className="flex items-start justify-between gap-4 border-b border-ink/10 bg-cream/95 px-5 py-4 backdrop-blur sm:px-6 sm:py-5">
            <div className="min-w-0">
              <h2 id={titleId} className="font-display text-lg font-bold leading-tight text-ink sm:text-xl">
                {title}
              </h2>
              {description ? (
                <p id={descriptionId} className="mt-1 text-xs leading-5 text-ink-muted sm:text-sm">
                  {description}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="-mr-1 shrink-0 rounded-full p-2 text-ink-muted transition hover:bg-ink/5 hover:text-ink"
              aria-label="Close dialog"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 scrollbar-thin sm:px-6 sm:py-6">
          {children}
        </div>
        {footer ? (
          <div className="border-t border-ink/10 bg-cream px-5 py-4 sm:px-6">{footer}</div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  loading?: boolean;
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  loading = false,
}: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      closeOnBackdrop={!loading}
      closeOnEscape={!loading}
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={loading} fullWidth>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            loading={loading}
            fullWidth
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <div className="flex gap-4">
        <div
          className={cn(
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl',
            tone === 'danger' ? 'bg-coral-soft text-coral' : 'bg-mint-100 text-pine',
          )}
        >
          {tone === 'danger' ? (
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Info className="h-5 w-5" aria-hidden="true" />
          )}
        </div>
        <p className="pt-1 text-sm leading-6 text-ink-muted">{description}</p>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Small status dot + success tick                                     */
/* ------------------------------------------------------------------ */

export function LiveDot({ label = 'Live' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-pine">
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-pine opacity-50" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-pine" />
      </span>
      {label}
    </span>
  );
}

export function SuccessTick({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex h-16 w-16 items-center justify-center rounded-full bg-pine text-cream shadow-[0_16px_36px_-16px_rgba(14,90,67,0.8)]',
        className,
      )}
    >
      <Check className="h-8 w-8" strokeWidth={2.5} aria-hidden="true" />
    </div>
  );
}
