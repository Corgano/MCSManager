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
import { computed, onMounted, onUnmounted, ref, watch } from "vue";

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

// Add mod form state
const addUrl = ref("");
const selectedFiles = ref<File[]>([]);
const addLoading = ref(false);
const dragActive = ref(false);
const fileInputEl = ref<HTMLInputElement | undefined>(undefined);

const MAX_VISIBLE = 3;

const visibleFiles = computed(() => selectedFiles.value.slice(0, MAX_VISIBLE));
const overflowCount = computed(() => Math.max(0, selectedFiles.value.length - MAX_VISIBLE));

const stripExt = (name: string) => name.replace(/\.[^/.]+$/, '');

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

const toggleDebounceTimer = ref<any>(null);
const pendingToggles = new Map<string, boolean>(); // file -> enabled

const flushPendingToggles = async () => {
  if (pendingToggles.size === 0 || !instanceId || !daemonId) return;
  const changes = Array.from(pendingToggles.entries());
  pendingToggles.clear();
  try {
    const { execute } = modManageToggleApi();
    for (const [file, enabled] of changes) {
      await execute({
        data: { daemonId, uuid: instanceId, file, enabled }
      });
    }
    await loadMods();
    await generatePackLink();
  } catch (err: any) {
    message.error(err.message);
    await loadMods();
  }
};

const scheduleToggle = (file: string, enabled: boolean) => {
  if (!instanceId || !daemonId) return;
  pendingToggles.set(file, enabled);
  if (toggleDebounceTimer.value) clearTimeout(toggleDebounceTimer.value);
  toggleDebounceTimer.value = setTimeout(() => {
    toggleDebounceTimer.value = null;
    flushPendingToggles();
  }, 2500);
};

const onToggle = async (mod: ManageModEntry) => {
  if (!instanceId || !daemonId) return;
  // Optimistic UI update
  mod.enabled = !mod.enabled;
  scheduleToggle(mod.file, mod.enabled);
};

const onTypeChange = async (mod: ManageModEntry, value: string) => {
  const enabled = value === "server" || value === "both";
  if (enabled === mod.enabled) return;
  mod.enabled = enabled;
  scheduleToggle(mod.file, enabled);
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

const onAddFromUrl = async () => {
  if (!instanceId || !daemonId || !addUrl.value.trim()) return;
  addLoading.value = true;
  try {
      const { execute } = modManageAddUrlApi();
    await execute({
      data: { daemonId, uuid: instanceId, url: addUrl.value.trim(), type: "both" as "server" | "client" | "both" }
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
    addSelectedFiles(Array.from(files));
  }
};

const handleDragOver = (e: DragEvent) => {
  e.preventDefault();
  dragActive.value = true;
};

const handleDragLeave = () => {
  dragActive.value = false;
};

const handleFileSelect = (e: Event) => {
  const target = e.target as HTMLInputElement;
  if (target.files?.[0]) {
    addSelectedFiles(Array.from(target.files));
    target.value = "";
  }
};

const addSelectedFiles = (files: File[]) => {
  const validExt = modFileHint.value;
  const valid = files.filter((f) => f.name.toLowerCase().endsWith(validExt));
  selectedFiles.value = [...selectedFiles.value, ...valid];
};

const removeFile = (file: File) => {
  selectedFiles.value = selectedFiles.value.filter((f) => f !== file);
};

const onUploadFiles = async () => {
  if (!instanceId || !daemonId || selectedFiles.value.length === 0) return;
  addLoading.value = true;
  try {
    for (const file of selectedFiles.value) {
      const content = await readFileAsBase64(file);
      const { execute } = modManageAddApi();
      await execute({
        data: { daemonId, uuid: instanceId, file: file.name, content, type: "both" as "server" | "client" | "both" }
      });
    }
    selectedFiles.value = [];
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

          <!-- Row 1: URL input + Add from URL button -->
          <div class="url-row">
            <a-input
              v-model="addUrl"
              :placeholder="`${t('TXT_CODE_MANAGE_MODS_URL_PLACEHOLDER')} (${modFileHint})`"
              class="url-input"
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

          <!-- Row 2: Inline drop zone + file pills + Select files + Upload Mods -->
          <div class="file-row">
            <div
              class="ant-input ant-input-lg drop-inline"
              :class="{ 'drag-active': dragActive }"
              @drop="handleDrop"
              @dragover.prevent="handleDragOver"
              @dragleave="handleDragLeave"
              @click.self="() => (fileInputEl as HTMLInputElement).click()"
            >
              <input
                ref="fileInputEl"
                type="file"
                multiple
                style="display: none"
                :accept="`.${modFileHint.slice(1)}`"
                @change="handleFileSelect"
              />
              <div class="drop-hint" v-if="selectedFiles.length === 0">
                {{ t("TXT_CODE_MANAGE_MODS_DROP_HINT", { ext: modFileHint }) }}
              </div>
              <div class="file-chips">
                <span
                  v-for="file in visibleFiles"
                  :key="file.name"
                  class="file-chip"
                >
                  {{ stripExt(file.name) }}
                  <span class="chip-remove" @click.stop="removeFile(file)">×</span>
                </span>
                <span v-if="overflowCount > 0" class="overflow-count">
                  (+{{ overflowCount }} more)
                </span>
              </div>
            </div>
            <a-button @click="() => (fileInputEl as HTMLInputElement).click()">
              {{ t("TXT_CODE_MANAGE_MODS_SELECT_FILES") }}
            </a-button>
            <a-button
              type="primary"
              :loading="addLoading"
              :disabled="selectedFiles.length === 0 || addLoading"
              @click="onUploadFiles"
            >
              {{ t("TXT_CODE_MANAGE_MODS_UPLOAD_MODS") }}
            </a-button>
          </div>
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

  <div v-if="packUrl && packFileName" class="pack-link-hint" style="margin-top: 10px; font-size: 12px; color: var(--color-gray-7)">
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
  font-size: 12px;
  color: var(--color-gray-7);
}
.add-section {
  margin-bottom: 16px;
  padding: 16px;
  border-radius: 6px;
}
.add-header {
  font-weight: 600;
  margin-bottom: 12px;
  font-size: 14px;
  color: var(--color-gray-10);
}
.url-row {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 10px;
}
.url-input {
  flex: 1;
  min-width: 0;
}
.file-row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.drop-inline {
  // Ant Design ant-input-lg base styles (from @ant-design/cssinjs design tokens)
  display: inline-flex;
  flex: 1;
  min-width: 0;
  padding: 0 15px;
  font-weight: 400;
  font-size: 16px;
  line-height: 1.5;
  color: var(--color-gray-10);
  background-color: var(--color-gray-2);
  border: 2px dashed var(--color-gray-5);
  border-radius: 4px;
  height: 40px;
  transition: all 0.3s;
  outline: none;
  cursor: text;

  // Flex layout for chips and hint
  align-items: center;
  gap: 8px;
}
.drop-inline.drag-active {
  border-color: var(--color-blue-6);
}
.file-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
  flex: 0 1 auto;
}
.file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  background: var(--color-gray-3);
  border: 1px solid var(--color-gray-6);
  border-radius: 12px;
  font-size: 12px;
  color: var(--color-gray-10);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 140px;
}
.chip-remove {
  color: var(--color-gray-7);
  cursor: pointer;
  font-weight: bold;
  line-height: 1;
  padding: 0 2px;
}
.chip-remove:hover {
  color: var(--color-red-6);
}
.overflow-count {
  font-size: 12px;
  color: var(--color-gray-7);
  white-space: nowrap;
}
.drop-hint {
  font-size: 14px;
  color: var(--color-gray-7);
  white-space: nowrap;
  text-align: left;
}
</style>
