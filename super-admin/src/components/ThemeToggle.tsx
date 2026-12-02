import type { ThemePreference } from '../hooks/useTheme';
import './ThemeToggle.css';

interface ThemeToggleProps {
  preference: ThemePreference;
  onSelectPreference: (next: ThemePreference) => void;
}

function SunIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

function MonitorIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="20" height="14" x="2" y="3" rx="2" />
      <line x1="8" x2="16" y1="21" y2="21" />
      <line x1="12" x2="12" y1="17" y2="21" />
    </svg>
  );
}

const OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string; icon: () => React.JSX.Element }> = [
  { value: 'light', label: 'Light', icon: SunIcon },
  { value: 'dark', label: 'Dark', icon: MoonIcon },
  { value: 'system', label: 'System', icon: MonitorIcon },
];

export function ThemeToggle({ preference, onSelectPreference }: ThemeToggleProps) {
  return (
    <div className="sa-theme-toggle" role="group" aria-label="Theme preference">
      {OPTIONS.map((option) => {
        const active = preference === option.value;
        const IconComponent = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            className="sa-theme-toggle__btn"
            aria-pressed={active}
            aria-label={`Use ${option.label.toLowerCase()} theme`}
            title={`${option.label} theme`}
            onClick={() => onSelectPreference(option.value)}
          >
            <IconComponent />
            <span className="sa-theme-toggle__label">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

