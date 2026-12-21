import { setTheme, useTheme } from '../state/theme';
import { Segments } from './parts';

export function ThemeSwitch({ className }: { className?: string }) {
  return (
    <Segments
      label="Look"
      className={className}
      value={useTheme()}
      onChoose={setTheme}
      options={[
        { value: 'mac', label: 'Like the Mac' },
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
      ]}
    />
  );
}
