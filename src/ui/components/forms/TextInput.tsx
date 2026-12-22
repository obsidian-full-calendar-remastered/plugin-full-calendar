export interface TextInputProps {
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'password';
  readOnly?: boolean;
  placeholder?: string;
  required?: boolean;
  className?: string;
}

export function TextInput({
  value,
  onChange,
  type = 'text',
  readOnly,
  placeholder,
  required,
  className
}: TextInputProps) {
  const displayValue = type === 'password' && readOnly ? '••••••••' : value || '';
  return (
    <input
      type={type}
      value={displayValue}
      onChange={e => onChange(e.target.value)}
      readOnly={readOnly}
      placeholder={placeholder}
      required={required}
      className={className}
    />
  );
}
