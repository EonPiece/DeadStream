export const ToggleSwitch = ({ label, checked, onChange }) => (
  <label className="switch" title={label}>
    <input
      type="checkbox"
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
      aria-label={label}
    />
    <span className="slider" aria-hidden="true" />
  </label>
);
