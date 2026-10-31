// sys0 has no backend behavior yet: the agent tree reads the host's
// live sidebar view in app.tsx. bb requires a server entry, so this is empty.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default function plugin(_bb: BbPluginApi) {}
