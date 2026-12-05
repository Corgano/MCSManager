<script setup lang="ts">
import CardPanel from "@/components/CardPanel.vue";
import CopyButton from "@/components/CopyButton.vue";
import { DeleteOutlined } from "@ant-design/icons-vue";
import { useLayoutCardTools } from "@/hooks/useCardTools";
import { useInstanceInfo } from "@/hooks/useInstance";
import { t } from "@/lang/i18n";
import type { LayoutCard } from "@/types";
import { modManageAddApi, modManageCapabilitiesApi, modManageDeleteApi, modManageListApi, modManagePackApi, modManageToggleApi, type ManageModEntry } from "@/services/apis/modManager";
import { message } from "ant-design-vue";
import { computed, onMounted, ref, watch } from "vue";

const props = defineProps<{
  card: LayoutCard;
}>();

const { getMetaOrRouteValue } = useLayoutCardTools(props.card);
const instanceId = getMetaOrRouteValue("instanceId");
const daemonId = getMetaOrRouteValue("daemonId");

const { instanceInfo } = useInstanceInfo({
  instanceId,
  daemonId,
  autoRefresh: true
});

const instanceType = computed(() => instanceInfo.value?.config?.type || "");

const supported = ref<boolean | undefined>(undefined);
const mods = ref<ManageModEntry[]>([]);
const loading = ref(false);
const packUrl = ref<string | null>(null);
const packFileName = ref<string | null>(null);
const fullPackUrl = computed(() => (packUrl.value ? window.location.origin + packUrl.value : ""));
const fileInputEl = ref<HTMLInputElement | undefined>(undefined);

const loadSupported = async () => {
  if (!instanceId || !daemonId) return;
  try {
    const { execute } = modManageCapabilitiesApi();
    const res = await execute({
      params: { daemonId, uuid: instanceId }
    });
    supported.value = res.value?.supported ?? false;
  } catch (err: any) {
    supported.value = false;
    console.error("Failed to load mod manage capabilities:", err.message);
  }
};

const loadMods = async () => {
  if (!instanceId || !daemonId) return;
  loading.value = true;
  try {
    const { execute } = modManageListApi();
    const res = await execute({
      params: { daemonId, uuid: instanceId }
    });
    mods.value = (res.value?.mods || []) as ManageModEntry[];
  } catch (err: any) {
    message.error(err.message);
    mods.value = [];
  } finally {
    loading.value = false;
  }
};

const generatePackLink = async () => {
  if (!instanceId || !daemonId) return;
  try {
    const { execute } = modManagePackApi();
    const res = await execute({
      data: { daemonId, uuid: instanceId }
    });
    packUrl.value = res.value?.url || null;
    packFileName.value = res.value?.fileName || null;
  } catch (err: any) {
    message.error(err.message);
  }
};

const onToggle = async (mod: ManageModEntry) => {
  if (!instanceId || !daemonId) return;
  try {
    const { execute } = modManageToggleApi();
    await execute({
      data: { daemonId, uuid: instanceId, file: mod.file, enabled: !mod.enabled }
    });
    await loadMods();
    message.success(t("TXT_CODE_7f0c746d"));
  } catch (err: any) {
    message.error(err.message);
  }
};

const onTypeChange = async (mod: ManageModEntry, value: string) => {
  // For handler-backed games (e.g. Terraria) the server/client/both class is
  // reflected through the enabled flag: server/both are enabled, client is not.
  const enabled = value === "server" || value === "both";
  if (enabled === mod.enabled) return;
  await onToggle({ ...mod, enabled });
};

const onDelete = async (mod: ManageModEntry) => {
  if (!instanceId || !daemonId) return;
  try {
    const { execute } = modManageDeleteApi();
    await execute({ data: { daemonId, uuid: instanceId, file: mod.file } });
    mods.value = mods.value.filter((m) => m.file !== mod.file);
    message.success(t("TXT_CODE_7f0c746d"));
  } catch (err: any) {
    message.error(err.message);
  }
};

const addFile = ref<File | null>(null);
const addType = ref<"server" | "client" | "both">("both");

const onAddMod = async () => {
  if (!instanceId || !daemonId || !addFile.value) return;
  loading.value = true;
  try {
    const content = await readFileAsBase64(addFile.value);
    const { execute } = modManageAddApi();
    await execute({
      data: { daemonId, uuid: instanceId, file: addFile.value.name, content, type: addType.value }
    });
    addFile.value = null;
    addType.value = "both";
    await loadMods();
    await generatePackLink();
    message.success(t("TXT_CODE_7f0c746d"));
  } catch (err: any) {
    message.error(err.message);
  } finally {
    loading.value = false;
  }
};

const readFileAsBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => {
      const data = reader.result as string;
      resolve(data.split(",")[1]);
    };
    reader.onerror = reject;
  });

const typeOptions = [
  { label: t("TXT_CODE_MANAGE_MODS_TYPE_SERVER"), value: "server" },
  { label: t("TXT_CODE_MANAGE_MODS_TYPE_CLIENT"), value: "client" },
  { label: t("TXT_CODE_MANAGE_MODS_TYPE_BOTH"), value: "both" }
];

const typeLabel = (type: string) => {
  const opt = typeOptions.find((o) => o.value === type);
  return opt ? opt.label : type;
};

const columns = computed(() => [
  {
    title: t("TXT_CODE_MANAGE_MODS_ENABLED"),
    key: "enabled",
    dataIndex: "enabled",
    width: 110,
    align: "center"
  },
  {
    title: t("TXT_CODE_NAME"),
    key: "name",
    dataIndex: "name",
    width: 220,
    sorter: (a: ManageModEntry, b: ManageModEntry) => a.name.localeCompare(b.name)
  },
  {
    title: t("TXT_CODE_MANAGE_MODS_TYPE"),
    key: "type",
    dataIndex: "type",
    width: 140,
    align: "center"
  },
  {
    title: t("TXT_CODE_MANAGE_MODS_DELETE"),
    key: "action",
    dataIndex: "action",
    width: 120,
    align: "center"
  }
]) as unknown as any[];

watch(
  () => [instanceId, daemonId],
  () => {
    loadSupported();
    loadMods();
  },
  { immediate: true }
);

onMounted(() => {
  loadSupported();
  loadMods();
});

</script>

<template>
  <CardPanel class="containerWrapper" style="height: 100%">
    <template #title>
      <div style="display: flex; align-items: center; gap: 8px">
        <appstore-outlined />
        {{ t("TXT_CODE_MANAGE_MODS") }}
      </div>
    </template>
    <template #body>
      <div style="padding: 16px">
        <div v-if="supported === false" class="alert">
          {{ t("TXT_CODE_MANAGE_MODS_NO_HANDLER", { game: instanceType }) }}
        </div>

        <a-space size="large" style="margin-bottom: 16px; display: flex; flex-wrap: wrap; gap: 12px">
          <a-input
            :value="addFile ? addFile.name : ''"
            :placeholder="t('TXT_CODE_MANAGE_MODS_ADD_PLACEHOLDER')"
            readonly
          >
            <template #addon>
              <a-button @click="() => (fileInputEl as any).click()">
                {{ t("TXT_CODE_MANAGE_MODS_ADD") }}
              </a-button>
            </template>
          </a-input>
          <a-select
            v-model:value="addType"
            :options="typeOptions"
            :placeholder="t('TXT_CODE_MANAGE_MODS_TYPE')"
            style="width: 140px"
          />
          <a-button
            type="primary"
            :loading="loading"
            :disabled="loading || !addFile || !supported"
            @click="onAddMod"
          >
            {{ t("TXT_CODE_MANAGE_MODS_ADD_MOD") }}
          </a-button>
          <a-button
            :loading="loading"
            :disabled="loading || !supported"
            @click="generatePackLink"
          >
            {{ t("TXT_CODE_MANAGE_MODS_PACK_LINK") }}
          </a-button>
          <template v-if="packUrl">
            <copy-button :value="fullPackUrl" size="small" />
          </template>
        </a-space>

        <a-table
          :data-source="mods"
          :columns="columns"
          :loading="loading"
          :row-key="record => record.file"
          :pagination="{ pageSize: 50 }"
          style="margin-top: 8px"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'enabled'">
              <a-checkbox
                :checked="(record as ManageModEntry).enabled"
                :disabled="loading"
                @change="() => onToggle(record as ManageModEntry)"
              />
            </template>
            <template v-if="column.key === 'type'">
              <a-select
                :value="(record as ManageModEntry).type"
                :options="typeOptions"
                :disabled="loading"
                style="width: 100%"
                @change="(value) => onTypeChange(record as ManageModEntry, value as string)"
              />
            </template>
            <template v-if="column.key === 'action'">
              <a-popconfirm
                :title="t('TXT_CODE_71155575')"
                :ok-text="t('TXT_CODE_d507abff')"
                :cancel-text="t('TXT_CODE_a0451c97')"
                @confirm="onDelete(record as ManageModEntry)"
              >
                <a-button type="link" size="small" danger :title="t('TXT_CODE_MANAGE_MODS_DELETE')">
                  <template #icon><delete-outlined style="font-size: 16px" /></template>
                </a-button>
              </a-popconfirm>
            </template>
          </template>
        </a-table>
      </div>
    </template>
  </CardPanel>

  <input
    ref="fileInputEl"
    type="file"
    style="display: none"
    accept=".tmod,.jar,.zip"
    @change="(e: Event) => {
      const target = e.target as HTMLInputElement;
      addFile = target.files?.[0] || null;
    }"
  />

  <div v-if="packUrl && packFileName" class="pack-link-hint" style="margin-top: 10px; font-size: 12px; color: rgba(0,0,0,0.65)">
    {{ t("TXT_CODE_MANAGE_MODS_PACK_LINK_HINT", { name: packFileName }) }}
  </div>
</template>

<style lang="scss" scoped>
.containerWrapper {
  overflow: hidden;
}
.alert {
  padding: 12px 16px;
  background: #fff7f0;
  border: 1px solid #ffa940;
  border-radius: 4px;
  color: #a04100;
  margin-bottom: 12px;
}
.pack-link-hint {
  margin-top: 10px;
}
</style>
