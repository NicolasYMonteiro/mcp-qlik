import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env" });
import { createQixSession } from "../src/qix/session.ts";

async function main() {
  const session = await createQixSession();
  try {
    const appId =
      process.env.QLIK_APP_ARBOVIROSE ||
      process.env.QLIK_APP_ARBO ||
      "";
    // try catalog / env
    const apps = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => k.startsWith("QLIK_APP")),
    );
    console.log(JSON.stringify({ apps }, null, 2));
    const id =
      appId ||
      process.env.QLIK_APP_ARBOVIROSES ||
      Object.values(apps).find((v) => /arbo/i.test(String(v))) ||
      "";
    if (!id) throw new Error("no arbo app id");
    const r = await session.readMeasure(String(id), "PzyaHm");
    console.log(
      JSON.stringify(
        {
          measureId: r.measureId,
          title: r.title,
          def: r.qDef || r.measureDef || r,
        },
        null,
        2,
      ),
    );
  } finally {
    await session.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
