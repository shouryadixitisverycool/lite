/**
 * The size of a native header's title. Android's own is a fixed 20 dp. A size
 * set here is in sp, so it grows with the system text size.
 */
export const headerTitleStyle: { fontSize?: number } = { fontSize: 20 };

/** Whether a native header keeps 16 beside its buttons. Android's does. */
export const headerHasGutter = true;
