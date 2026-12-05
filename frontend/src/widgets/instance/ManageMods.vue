<script setup lang="ts">
import CardPanel from "@/components/CardPanel.vue";
import CopyButton from "@/components/CopyButton.vue";
import { DeleteOutlined, UploadOutlined, LinkOutlined } from "@ant-design/icons-vue";
import { useLayoutCardTools } from "@/hooks/useCardTools";
import { useInstanceInfo } from "@/hooks/useInstance";
import { t } from "@/lang/i18n";
import type { LayoutCard } from "@/types";
import { modManageAddApi, modManageAddUrlApi, modManageCapabilitiesApi, modManageDeleteApi, modManageListApi, modManagePackApi, modManageToggleApi, type ManageModEntry } from "@/services/apis/modManager";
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

// Determine the mod file extension hint based on game type
const modFileHint = computed(() => {
  const t = instanceType.value;
  if (t.startsWith("minecraft")) return ".jar";
  if (t === "steam/terraria") return ".tmod";
  return ".tmod";
});

const supported = ref<boolean | undefined>(undefined);
const mods = ref<ManageModEntry[]>([]);
const loading = ref(false);
const packUrl = ref<string | null>(null);
const packFileName = ref<string | null>(null);
const fullPackUrl = computed(() => (packUrl.value ? window.location.origin + packUrl.value : ""));
const fileInputEl = ref<HTMLInputElement | undefined>(undefined);

// Add mod form state
const addUrl = ref("");
const addFile = ref<File | null>(null);
const addType = ref<"server" | "client" | "both">("both");
const addLoading = ref(false);
const dragActive = ref(false);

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
    await generatePackLink();
    message.success(t("TXT_CODE_7f0c746d"));
  } catch (err: any) {
    message.error(err.message);
  }
};

const onTypeChange = async (mod: ManageModEntry, value: string) => {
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
    await generatePackLink();
    message.success(t("TXT_CODE_7f0c746d"));
  } catch (err: any) {
    message.error(err.message);
  }
};

const readFileAsBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsArrayBuffer(file);
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result as ArrayBuffer);
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
      resolve(btoa(binary));
    };
    reader.onerror = reject;
  });

const onAddFromFile = async () => {
  if (!instanceId || !daemonId || !addFile.value) return;
  addLoading.value = true;
  try {
    const content = await readFileAsBase64(addFile.value);
    const { execute } = modManageAddApi();
    await execute({
      data: { daemonId, uuid: instanceId, file: addFile.value.name, content, type: addType.value }
    });
    addFile.value = null;
    addType.value = "both";
    const fileInput = fileInputEl?.value as HTMLInputElement | undefined;
    if (fileInput) fileInput.value = "";
    await loadMods();
    await generatePackLink();
    message.success(t("TXT_CODE_7f0c746d"));
  } catch (err: any) {
    message.error(err.message);
  } finally {
    addLoading.value = false;
  }
};

const onAddFromUrl = async () => {
  if (!instanceId || !daemonId || !addUrl.value.trim()) return;
  addLoading.value = true;
  try {
    const { execute } = modManageAddUrlApi();
    await execute({
      data: { daemonId, uuid: instanceId, url: addUrl.value.trim(), type: addType.value }
    });
    addUrl.value = "";
    await loadMods();
    await generatePackLink();
    message.success(t("TXT_CODE_7f0c746d"));
  } catch (err: any) {
    message.error(err.message);
  } finally {
    addLoading.value = false;
  }
};

const handleDrop = (e: DragEvent) => {
  e.preventDefault();
  dragActive.value = false;
  const files = e.dataTransfer?.files;
  if (files && files.length > 0) {
    addFile.value = files[0];
    onAddFromFile();
  }
};

const handleDragOver = (e: DragEvent) => {
  e.preventDefault();
  dragActive.value = true;
};

const handleDragLeave = () => {
  dragActive.value = false;
};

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

        <!-- Add Mod Section -->
        <div class="add-section">
          <div class="add-header">{{ t("TXT_CODE_MANAGE_MODS_ADD_HEADER") }}</div>
          <div class="add-row">
            <a-input
              v-model="addUrl"
              :placeholder="`${t('TXT_CODE_MANAGE_MODS_URL_PLACEHOLDER')} (${modFileHint})`"
              style="flex: 1"
            />
            <a-button
              type="primary"
              :loading="addLoading"
              :disabled="addLoading || !addUrl.trim() || !supported"
              @click="onAddFromUrl"
            >
              {{ t("TXT_CODE_MANAGE_MODS_ADD_FROM_URL") }}
            </a-button>
          </div>
          <div class="add-row">
            <span class="add-or">{{ t("TXT_CODE_MANAGE_MODS_OR") }}</span>
          </div>
          <div
            class="drop-zone"
            :class="{ 'drag-active': dragActive }"
            @drop="handleDrop"
            @dragover.prevent="handleDragOver"
            @dragleave="handleDragLeave"
          >
            <input
              ref="fileInputEl"
              type="file"
              style="display: none"
              :accept="`.${modFileHint.slice(1)}`"
              @change="(e: Event) => {
                const target = e.target as HTMLInputElement;
                if (target.files?.[0]) { addFile = target.files[0]; onAddFromFile(); }
              }"
            />
            <div class="drop-zone-content">
              <upload-outlined class="drop-icon" />
              <div class="drop-text">{{ t("TXT_CODE_MANAGE_MODS_DROP_TEXT") }}</div>
              <div class="drop-hint">{{ t("TXT_CODE_MANAGE_MODS_DROP_HINT", { ext: modFileHint }) }}</div>
              <a-button
                style="margin-top: 8px"
                :loading="addLoading"
                :disabled="addLoading || !supported"
                @click="() => (fileInputEl as any).click()"
              >
                {{ t("TXT_CODE_MANAGE_MODS_SELECT_FILES") }}
              </a-button>
            </div>
          </div>
          <a-button
            type="primary"
            :loading="addLoading"
            :disabled="addLoading || (!addFile && !addUrl.trim()) || !supported"
            @click="addFile ? onAddFromFile() : onAddFromUrl"
          >
            {{ t("TXT_CODE_MANAGE_MODS_ADD_MOD") }}
          </a-button>
        </div>

        <a-divider style="margin: 16px 0" />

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

        <div style="display: flex; justify-content: flex-end; margin-top: 12px">
          <a-button
            :loading="loading"
            :disabled="loading || !supported"
            @click="generatePackLink"
          >
            {{ t("TXT_CODE_MANAGE_MODS_PACK_LINK") }}
            <template #icon><link-outlined /></template>
          </a-button>
          <template v-if="packUrl">
            <copy-button :value="fullPackUrl" size="small" style="margin-left: 8px" />
          </template>
        </div>
      </div>
    </template>
  </CardPanel>

  <div v-if="packUrl && packFileName" class="pack-link-hint" style="margin-top: 10px; font-size: 12px; color: var(--text-color-secondary, rgba(0,0,0,0.45))">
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
.add-section {
  margin-bottom: 16px;
  padding: 16px;
  background: var(--bg-color, #fff);
  border: 1px solid var(--border-color-split, #d9d9d9);
  border-radius: 6px;
}
.add-header {
  font-weight: 600;
  margin-bottom: 12px;
  font-size: 14px;
  color: var(--heading-color, rgba(0, 0, 0, 0.85));
}
.add-row {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 12px;
}
.add-or {
  width: 30px;
  text-align: center;
  font-size: 12px;
  color: var(--text-color-secondary, rgba(0, 0, 0, 0.45));
}
.drop-zone {
  border: 2px dashed var(--border-color-split, #d9d9d9);
  border-radius: 6px;
  padding: 24px;
  text-align: center;
  margin-bottom: 12px;
  cursor: pointer;
  transition: border-color 0.2s, background-color 0.2s;
}
.drop-zone.drag-active {
  border-color: var(--primary-color, #1890ff);
  background-color: var(--primary-color-light, rgba(24, 144, 255, 0.1));
}
.drop-icon {
  font-size: 32px;
  color: var(--text-color-secondary, rgba(0, 0, 0, 0.25));
  margin-bottom: 8px;
}
.drop-text {
  font-size: 14px;
  font-weight: 500;
  margin-bottom: 4px;
  color: var(--heading-color, rgba(0, 0, 0, 0.85));
}
.drop-hint {
  font-size: 12px;
  color: var(--text-color-secondary, rgba(0, 0, 0, 0.45));
}
</style>
