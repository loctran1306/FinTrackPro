import { useEffect, useState } from 'react';

/**
 * Trì hoãn cập nhật giá trị cho đến khi không có thay đổi mới sau khoảng thời gian delay (ms).
 */
export function useDebounce<T>(value: T, delay = 300): T {
  const [debouncedValue, setDebouncedValue] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);

    return () => clearTimeout(timer);
  }, [value, delay]);

  return debouncedValue;
}
