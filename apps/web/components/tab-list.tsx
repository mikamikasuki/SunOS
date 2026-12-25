'use client';
import { Children, cloneElement, isValidElement, type ButtonHTMLAttributes, type HTMLAttributes } from 'react';

/** One keyboard stop per tab group; arrow keys select and focus the adjacent tab. */
export function TabList({ children, onKeyDown, ...props }: HTMLAttributes<HTMLDivElement>) {
  const tabs = Children.toArray(children).filter((child) => isValidElement<ButtonHTMLAttributes<HTMLButtonElement>>(child) && child.props.role === 'tab');
  const enabled = tabs.filter((child) => isValidElement<ButtonHTMLAttributes<HTMLButtonElement>>(child) && !child.props.disabled && child.props['aria-disabled'] !== true && child.props['aria-disabled'] !== 'true');
  const active = enabled.find((child) => isValidElement<ButtonHTMLAttributes<HTMLButtonElement>>(child) && (child.props['aria-selected'] === true || child.props['aria-selected'] === 'true')) ?? enabled[0];
  const activeIndex = active === undefined ? -1 : tabs.indexOf(active);
  let tabIndex = 0;
  return <div {...props} role="tablist" onKeyDown={(event) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[role="tab"]') : null;
    if (!target || target.closest('[role="tablist"]') !== event.currentTarget) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')].filter((button) => button.closest('[role="tablist"]') === event.currentTarget && !button.disabled && button.getAttribute('aria-disabled') !== 'true');
    const index = buttons.indexOf(target);
    const vertical = props['aria-orientation'] === 'vertical';
    const next = vertical ? 'ArrowDown' : 'ArrowRight', previous = vertical ? 'ArrowUp' : 'ArrowLeft';
    let destination: number;
    if (event.key === next) destination = (index + 1) % buttons.length;
    else if (event.key === previous) destination = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') destination = 0;
    else if (event.key === 'End') destination = buttons.length - 1;
    else return;
    if (!buttons.length || index < 0) return;
    event.preventDefault();
    buttons[destination].click();
    buttons[destination].focus();
  }}>{Children.map(children, (child) => isValidElement<ButtonHTMLAttributes<HTMLButtonElement>>(child) && child.props.role === 'tab' ? cloneElement(child, { tabIndex: tabIndex++ === activeIndex ? 0 : -1 }) : child)}</div>;
}
