// Run once on your own computer: npm run login
// Asks for your phone, the Telegram code and (if set) your 2FA password,
// then prints a session string. Put it in the TG_SESSION env var on the host.
const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");
const input = require("input");

(async () => {
  const apiId = Number(process.env.API_ID || (await input.text("API ID: ")));
  const apiHash = process.env.API_HASH || (await input.text("API HASH: "));
  const client = new TelegramClient(new StringSession(""), apiId, apiHash, { connectionRetries: 5 });
  await client.start({
    phoneNumber: () => input.text("Phone (+98...): "),
    phoneCode: () => input.text("Code from Telegram: "),
    password: () => input.password("2FA password (if any): "),
    onError: (e) => console.error(e),
  });
  console.log("\n===== TG_SESSION (keep it secret) =====\n");
  console.log(client.session.save());
  console.log("\n=======================================\n");
  await client.disconnect();
  process.exit(0);
})();
