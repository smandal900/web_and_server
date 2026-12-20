import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Pagination, pageCount } from './Pagination';

describe('pageCount', () => {
  it('rounds up, and is never less than 1', () => {
    expect(pageCount(0, 24)).toBe(1);
    expect(pageCount(24, 24)).toBe(1);
    expect(pageCount(25, 24)).toBe(2);
    expect(pageCount(500, 12)).toBe(42);
  });
});

describe('Pagination', () => {
  const setup = (page: number, total = 100) => {
    const onPage = vi.fn();
    const onSize = vi.fn();
    render(<Pagination page={page} total={total} size={24} sizes={[12, 24, 48]} onPage={onPage} onSize={onSize} />);
    return { onPage, onSize };
  };

  it('on the first page, first and previous are off', () => {
    const { onPage } = setup(1);
    expect(screen.getByText('Page 1 of 5')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'First page' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPage).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole('button', { name: 'Last page' }));
    expect(onPage).toHaveBeenCalledWith(5);
  });

  it('on the last page, next and last are off', () => {
    const { onPage } = setup(5);
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Last page' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(onPage).toHaveBeenCalledWith(4);
    fireEvent.click(screen.getByRole('button', { name: 'First page' }));
    expect(onPage).toHaveBeenCalledWith(1);
  });

  it('without sizes it is the buttons only, with no "Entries per page"', () => {
    const onPage = vi.fn();
    render(<Pagination page={2} total={100} size={24} onPage={onPage} />);
    expect(screen.queryByLabelText('Entries per page')).toBeNull();
    expect(screen.getByText('Page 2 of 5')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPage).toHaveBeenCalledWith(3);
  });

  it('reports the chosen number of entries per page as a number', () => {
    const { onSize } = setup(1);
    expect((screen.getByLabelText('Entries per page') as HTMLSelectElement).value).toBe('24');
    fireEvent.change(screen.getByLabelText('Entries per page'), { target: { value: '48' } });
    expect(onSize).toHaveBeenCalledWith(48);
  });
});
