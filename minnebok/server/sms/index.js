// Plassholder – SMS-leverandørene fylles inn.
export function createSmsProvider({ log }) {
  return {
    name: 'console',
    async send({ to, text }) {
      log.info(`SMS til ${to}: ${text}`);
      return { providerId: null };
    },
  };
}
