/** The room two people share. The order of the ids does not matter. */
export const conversationRoom = (a: string, b: string): string => [a, b].sort().join('-');
