import { Stack } from "@earendil-works/elanor-react";
import {
  ErrorLine,
  RowList,
  RowNote,
  SwitchRow,
  useAction,
  useHeld,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";

import { MyDevices } from "./contract.ts";
import { messages } from "./messages.ts";
import {
  canNotify,
  currentSubscription,
  subscribe,
  wireOf,
} from "./subscription.ts";

const READ = ["endpoints"] as const;

export const DeviceSection = () => {
  const { t } = useMessages(messages);
  const hold = useHeld(MyDevices, {}, READ);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const action = useAction(held);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [problem, setProblem] = useState<"blocked" | "failed">();
  const supported = canNotify();

  useEffect(() => {
    if (supported) {
      void (async () => {
        const now = await currentSubscription();

        setEndpoint(now?.endpoint ?? null);
      })();
    }
  }, [supported]);

  if (!supported) {
    return <RowNote>{t("unsupported")}</RowNote>;
  }

  if (held === undefined) {
    return null;
  }

  const { endpoints } = held.data;
  const isOn = endpoint !== null && endpoints.includes(endpoint);

  const turnOn = async (): Promise<void> => {
    if ((await Notification.requestPermission()) !== "granted") {
      setProblem("blocked");

      return;
    }

    await action.run(async (ctx) => {
      const key = await held.plain.key({}, ctx);
      const subscription = await subscribe(key).catch(() => null);

      if (subscription === null) {
        setProblem("failed");

        return;
      }

      await held.plain.add(wireOf(subscription), ctx);
      setEndpoint(subscription.endpoint);
    });
  };

  const turnOff = async (): Promise<void> => {
    if (endpoint !== null) {
      await action.run(async (ctx) => held.plain.remove({ endpoint }, ctx));
    }

    await (await currentSubscription())?.unsubscribe();
    setEndpoint(null);
  };

  return (
    <Stack align="stretch" gap="small">
      <RowList>
        <SwitchRow
          checked={isOn}
          data={{ "data-cairn-push": "device" }}
          disabled={action.pending}
          label={t("onThisDevice")}
          onChange={(on) => {
            setProblem(undefined);
            void (on ? turnOn() : turnOff());
          }}
        />
      </RowList>
      <RowNote>{t("note")}</RowNote>
      <ErrorLine text={problem === undefined ? action.error : t(problem)} />
    </Stack>
  );
};
