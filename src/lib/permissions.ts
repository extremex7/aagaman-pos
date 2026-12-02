import type { Permission, Role } from '../types';

export const PERMISSIONS: { id: Permission; label: string; hint: string }[] = [
  { id: 'void', label: 'Void items', hint: 'Remove a dish after it was sent to the kitchen' },
  { id: 'comp', label: 'Comp items', hint: 'Give a dish for free' },
  { id: 'discount', label: 'Discounts', hint: 'Take % or $ off a bill' },
  { id: 'cancelOrder', label: 'Cancel orders', hint: 'Reject online orders, void whole orders, clear unpaid tables' },
  { id: 'editFloor', label: 'Edit floor plan', hint: 'Move, add or remove tables and landmarks' },
  { id: 'editMenu', label: 'Edit menu', hint: 'Add dishes, change prices, options and categories' },
  { id: 'manageStaff', label: 'Manage staff', hint: 'Add staff, change roles and PINs' },
  { id: 'settings', label: 'Change settings', hint: 'POS settings in the ☰ menu' },
  { id: 'viewActivity', label: 'View activity log', hint: 'See every void, comp and discount' },
  { id: 'viewReports', label: 'View reports', hint: 'Day summary: sales, payments, tips, GST' },
];

/** Staff take orders, send to kitchen, take payment and send receipts. Everything below needs a manager. */
export const ROLE_PERMS: Record<Role, Permission[]> = {
  staff: [],
  manager: PERMISSIONS.map((p) => p.id),
};

export const ROLE_LABEL: Record<Role, string> = { staff: 'Staff', manager: 'Manager' };

export function can(role: Role | undefined | null, perm: Permission): boolean {
  return !!role && ROLE_PERMS[role].includes(perm);
}

export function permissionLabel(perm: Permission): string {
  return PERMISSIONS.find((p) => p.id === perm)?.label.toLowerCase() ?? perm;
}
