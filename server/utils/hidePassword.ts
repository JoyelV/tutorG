/** Schema option: res.json() serialises documents with toJSON, so a hash can never be sent by accident. */
export const hidePassword = {
  toJSON: {
    transform: (_doc: unknown, json: Record<string, any>) => {
      delete json.password;
      return json;
    },
  },
};
