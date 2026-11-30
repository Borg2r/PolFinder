// Plassholder – e-postleverandørene fylles inn.
export function createMailProvider({ log }) {
  return {
    name: 'console',
    async send({ to, subject, text }) {
      log.info(`E-post til ${to}: ${subject}\n${text}`);
      return { providerId: null };
    },
  };
}
