'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Container,
  Group,
  Loader,
  Modal,
  Stack,
  Switch,
  Tabs,
  Text,
  TextInput,
  Title,
  Tooltip
} from '@mantine/core'
import { notifications } from '@mantine/notifications'
import {
  IconArrowLeft,
  IconBook,
  IconDownload,
  IconFolderPlus,
  IconGitBranch,
  IconLink,
  IconPlus,
  IconRefresh,
  IconTools,
  IconTrash
} from '@tabler/icons-react'
import { useUser } from '@/lib/auth'
import { libraryApi, type LibraryListItem } from '@/lib/libraryApi'
import type { LibraryCatalogEntry, LibraryCatalogSource } from '@/lib/libraries/types'

export default function LibrariesPage() {
  const { user, loading: authLoading } = useUser()
  const [libraries, setLibraries] = useState<LibraryListItem[]>([])
  const [catalogs, setCatalogs] = useState<LibraryCatalogSource[]>([])
  const [catalogEntries, setCatalogEntries] = useState<LibraryCatalogEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Modals
  const [showClone, setShowClone] = useState(false)
  const [cloneUrl, setCloneUrl] = useState('')
  const [showLink, setShowLink] = useState(false)
  const [linkDir, setLinkDir] = useState('')
  const [showInit, setShowInit] = useState(false)
  const [initDir, setInitDir] = useState('')
  const [initId, setInitId] = useState('')
  const [initName, setInitName] = useState('')
  const [initDesc, setInitDesc] = useState('')
  const [initGit, setInitGit] = useState(true)
  const [showAddCatalog, setShowAddCatalog] = useState(false)
  const [catName, setCatName] = useState('')
  const [catUrl, setCatUrl] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const refresh = async () => {
    setLoading(true)
    setError(null)
    try {
      const [libRes, catRes] = await Promise.all([
        libraryApi.list({ includeComponents: false }),
        libraryApi.listCatalogs(),
      ])
      setLibraries(libRes.libraries)
      setCatalogs(catRes.catalogs)
      setCatalogEntries(catRes.entries || [])
    } catch (e: any) {
      setError(e?.message || 'Failed to load libraries')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (user) refresh()
  }, [user])

  const handleToggleVisible = async (lib: LibraryListItem, visible: boolean) => {
    setBusyId(lib.id)
    try {
      await libraryApi.updateFlags(lib.id, { visible })
      setLibraries(prev => prev.map(x => (x.id === lib.id ? { ...x, visible } : x)))
    } catch (e: any) {
      notifications.show({ title: 'Update failed', message: e.message, color: 'red' })
    } finally {
      setBusyId(null)
    }
  }

  const handleToggleLive = async (lib: LibraryListItem, live_override: boolean) => {
    setBusyId(lib.id)
    try {
      await libraryApi.updateFlags(lib.id, { live_override })
      setLibraries(prev => prev.map(x => (x.id === lib.id ? { ...x, live_override } : x)))
      notifications.show({
        title: live_override ? 'Live override enabled' : 'Live override disabled',
        message: live_override
          ? `"${lib.name}" now resolves from its local working tree.`
          : `"${lib.name}" now resolves from pinned snapshots and commits.`,
        color: live_override ? 'orange' : 'blue',
      })
    } catch (e: any) {
      notifications.show({ title: 'Update failed', message: e.message, color: 'red' })
    } finally {
      setBusyId(null)
    }
  }

  const handleFetch = async (lib: LibraryListItem) => {
    setBusyId(lib.id)
    try {
      await libraryApi.fetchUpdates(lib.id)
      notifications.show({ title: 'Fetched', message: `Fetched updates for "${lib.name}".`, color: 'green' })
      await refresh()
    } catch (e: any) {
      notifications.show({ title: 'Fetch failed', message: e.message, color: 'red' })
    } finally {
      setBusyId(null)
    }
  }

  const handleRemove = async (lib: LibraryListItem) => {
    setBusyId(lib.id)
    try {
      await libraryApi.remove(lib.id)
      notifications.show({
        title: lib.source_kind === 'local' ? 'Library unlinked' : 'Library removed',
        message: `"${lib.name}" was removed from obliq-2.`,
        color: 'blue',
      })
      await refresh()
    } catch (e: any) {
      notifications.show({ title: 'Remove failed', message: e.message, color: 'red' })
    } finally {
      setBusyId(null)
    }
  }

  const handleClone = async (urlToClone?: string) => {
    const url = (urlToClone ?? cloneUrl).trim()
    if (!url) return
    setSubmitting(true)
    try {
      const res = await libraryApi.clone(url)
      notifications.show({ title: 'Cloned', message: `Cloned "${res.library.name}".`, color: 'green' })
      setShowClone(false)
      setCloneUrl('')
      await refresh()
    } catch (e: any) {
      notifications.show({ title: 'Clone failed', message: e.message, color: 'red' })
    } finally {
      setSubmitting(false)
    }
  }

  const handleLink = async () => {
    if (!linkDir.trim()) return
    setSubmitting(true)
    try {
      const res = await libraryApi.linkLocal(linkDir.trim())
      notifications.show({ title: 'Linked', message: `Linked "${res.library.name}".`, color: 'green' })
      setShowLink(false)
      setLinkDir('')
      await refresh()
    } catch (e: any) {
      notifications.show({ title: 'Link failed', message: e.message, color: 'red' })
    } finally {
      setSubmitting(false)
    }
  }

  const handleInit = async () => {
    if (!initDir.trim() || !initId.trim() || !initName.trim()) return
    setSubmitting(true)
    try {
      const res = await libraryApi.initLocal({
        dirPath: initDir.trim(),
        id: initId.trim(),
        name: initName.trim(),
        description: initDesc.trim(),
        gitInit: initGit,
      })
      notifications.show({ title: 'Library created', message: `Created "${res.library.name}".`, color: 'green' })
      setShowInit(false)
      setInitDir('')
      setInitId('')
      setInitName('')
      setInitDesc('')
      await refresh()
    } catch (e: any) {
      notifications.show({ title: 'Create failed', message: e.message, color: 'red' })
    } finally {
      setSubmitting(false)
    }
  }

  const handleRescanPeers = async () => {
    setScanning(true)
    try {
      const res = await libraryApi.rescanPeerFolders(false)
      await refresh()
      const msg =
        res.added.length > 0
          ? `Added ${res.added.length} local librar${res.added.length === 1 ? 'y' : 'ies'}: ${res.added.join(', ')}.`
          : res.pruned.length > 0
          ? `Removed ${res.pruned.length} missing librar${res.pruned.length === 1 ? 'y' : 'ies'}.`
          : `Scanned library folders (${res.discoveredCount} detected, all up to date).`
      notifications.show({ title: 'Library scan complete', message: msg, color: 'blue' })
    } catch (e: any) {
      notifications.show({ title: 'Scan failed', message: e.message, color: 'red' })
    } finally {
      setScanning(false)
    }
  }

  const handleAddCatalog = async () => {
    if (!catUrl.trim()) return
    setSubmitting(true)
    try {
      await libraryApi.addCatalog(catName.trim() || catUrl.trim(), catUrl.trim())
      setShowAddCatalog(false)
      setCatName('')
      setCatUrl('')
      await refresh()
    } catch (e: any) {
      notifications.show({ title: 'Add catalog failed', message: e.message, color: 'red' })
    } finally {
      setSubmitting(false)
    }
  }

  if (authLoading || loading) {
    return (
      <Container size="lg" py="xl">
        <Group justify="center" py="xl">
          <Loader />
        </Group>
      </Container>
    )
  }

  const installedIds = new Set(libraries.map(l => l.id))

  return (
    <Container size="lg" py="xl">
      <Group justify="space-between" mb="lg">
        <Group>
          <Button component={Link} href="/models" variant="subtle" leftSection={<IconArrowLeft size={16} />}>
            My Models
          </Button>
          <div>
            <Title order={2}>Component Libraries</Title>
            <Text size="sm" c="dimmed">
              Manage reusable subsystem libraries, Git clones, palette visibility, and Component Authoring Mode.
            </Text>
          </div>
        </Group>
        <Group>
          <Tooltip label="Scan bundled workspace libraries and sibling directories for folders with obliq-library.json">
            <Button
              variant="default"
              leftSection={<IconRefresh size={16} />}
              loading={scanning}
              onClick={handleRescanPeers}
            >
              Scan Local Folders
            </Button>
          </Tooltip>
          <Button variant="light" leftSection={<IconDownload size={16} />} onClick={() => setShowClone(true)}>
            Clone Git Repo
          </Button>
          <Button variant="light" leftSection={<IconLink size={16} />} onClick={() => setShowLink(true)}>
            Link Local Folder
          </Button>
          <Button leftSection={<IconFolderPlus size={16} />} onClick={() => setShowInit(true)}>
            New Library
          </Button>
        </Group>
      </Group>

      {error && (
        <Alert color="red" mb="md" title="Error">
          {error}
        </Alert>
      )}

      <Tabs defaultValue="installed">
        <Tabs.List mb="md">
          <Tabs.Tab value="installed" leftSection={<IconBook size={16} />}>
            Installed ({libraries.length})
          </Tabs.Tab>
          <Tabs.Tab value="discover" leftSection={<IconDownload size={16} />}>
            Discover &amp; Catalogs ({catalogEntries.length})
          </Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="installed">
          {libraries.length === 0 ? (
            <Card withBorder p="xl" ta="center">
              <Text fw={500} mb="xs">No component libraries registered yet.</Text>
              <Text size="sm" c="dimmed" mb="md">
                Clone a Git library repository, link an existing folder on disk, or create a new local library to author components.
              </Text>
              <Group justify="center">
                <Button variant="light" onClick={() => setShowClone(true)}>Clone Git Repo</Button>
                <Button onClick={() => setShowInit(true)}>New Library</Button>
              </Group>
            </Card>
          ) : (
            <Stack gap="md">
              {libraries.map(lib => (
                <Card key={lib.id} withBorder shadow="xs" p="md">
                  <Group justify="space-between" align="flex-start" wrap="nowrap">
                    <div style={{ flex: 1 }}>
                      <Group gap="xs" mb={4}>
                        <Text fw={600} size="lg">{lib.name}</Text>
                        <Badge size="sm" variant="light" color={lib.source_kind === 'local' ? 'teal' : 'blue'}>
                          {lib.source_kind === 'local' ? 'Local (Editable)' : 'Git Clone'}
                        </Badge>
                        {lib.auto_discovered && (
                          <Tooltip label="Automatically discovered in the workspace or a sibling directory">
                            <Badge size="sm" variant="dot" color="violet">
                              Auto-Discovered
                            </Badge>
                          </Tooltip>
                        )}
                        <Badge size="sm" variant="outline" color="gray">
                          {lib.componentCount} component{lib.componentCount === 1 ? '' : 's'}
                        </Badge>
                        {lib.gitStatus.isGitRepo && (
                          <Badge size="sm" variant="light" color={lib.gitStatus.dirty ? 'orange' : 'green'} leftSection={<IconGitBranch size={12} />}>
                            {lib.gitStatus.branch || 'detached'}
                            {lib.gitStatus.headCommit ? ` · ${lib.gitStatus.headCommit.slice(0, 7)}` : ''}
                            {lib.gitStatus.dirty ? ' · dirty' : ''}
                          </Badge>
                        )}
                      </Group>
                      <Text size="sm" c="dimmed" mb={6}>
                        {lib.description || 'No description'}
                      </Text>
                      <Text size="xs" c="dimmed" ff="monospace">
                        id: {lib.id} · path: {lib.local_path}
                      </Text>
                      {lib.manifestError && (
                        <Alert color="red" mt="xs" py={6}>
                          {lib.manifestError}
                        </Alert>
                      )}
                    </div>

                    <Stack gap="xs" align="flex-end">
                      <Group gap="md">
                        <Switch
                          size="xs"
                          label="Show in Palette"
                          checked={lib.visible}
                          disabled={busyId === lib.id}
                          onChange={e => handleToggleVisible(lib, e.currentTarget.checked)}
                        />
                        <Tooltip label="Resolve components from the local working tree instead of pinned commits (marks exports dirty)">
                          <Switch
                            size="xs"
                            color="orange"
                            label="Live Override"
                            checked={lib.live_override}
                            disabled={busyId === lib.id}
                            onChange={e => handleToggleLive(lib, e.currentTarget.checked)}
                          />
                        </Tooltip>
                      </Group>
                      <Group gap="xs">
                        <Button
                          size="xs"
                          variant="light"
                          color="violet"
                          component={Link}
                          href={`/libraries/${encodeURIComponent(lib.id)}`}
                          leftSection={<IconTools size={14} />}
                        >
                          {lib.source_kind === 'local' ? 'Authoring Mode' : 'Inspect Library'}
                        </Button>
                        {lib.gitStatus.isGitRepo && lib.repo_url && (
                          <Button
                            size="xs"
                            variant="default"
                            loading={busyId === lib.id}
                            leftSection={<IconRefresh size={14} />}
                            onClick={() => handleFetch(lib)}
                          >
                            Fetch
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="subtle"
                          color="red"
                          loading={busyId === lib.id}
                          leftSection={<IconTrash size={14} />}
                          onClick={() => handleRemove(lib)}
                        >
                          {lib.source_kind === 'local' ? 'Unlink' : 'Remove'}
                        </Button>
                      </Group>
                    </Stack>
                  </Group>
                </Card>
              ))}
            </Stack>
          )}
        </Tabs.Panel>

        <Tabs.Panel value="discover">
          <Group justify="space-between" mb="md">
            <Text size="sm" c="dimmed">
              Add JSON catalog URLs or local catalog files to list libraries available to clone.
            </Text>
            <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setShowAddCatalog(true)}>
              Add Catalog Source
            </Button>
          </Group>

          {catalogs.length > 0 && (
            <Stack gap="xs" mb="lg">
              {catalogs.map(c => (
                <Card key={c.id} withBorder py="xs" px="md">
                  <Group justify="space-between">
                    <div>
                      <Text size="sm" fw={500}>{c.name}</Text>
                      <Text size="xs" c="dimmed" ff="monospace">{c.url}</Text>
                    </div>
                    <Button
                      size="xs"
                      variant="subtle"
                      color="red"
                      onClick={async () => {
                        await libraryApi.removeCatalog(c.id)
                        await refresh()
                      }}
                    >
                      Remove
                    </Button>
                  </Group>
                </Card>
              ))}
            </Stack>
          )}

          {catalogEntries.length === 0 ? (
            <Card withBorder p="lg" ta="center">
              <Text size="sm" c="dimmed">
                No catalog libraries available. Add a catalog source or click &ldquo;Clone Git Repo&rdquo; directly.
              </Text>
            </Card>
          ) : (
            <Stack gap="sm">
              {catalogEntries.map(entry => (
                <Card key={`${entry.id}-${entry.repoUrl}`} withBorder p="md">
                  <Group justify="space-between">
                    <div>
                      <Group gap="xs">
                        <Text fw={600}>{entry.name}</Text>
                        <Badge size="xs" variant="light">{entry.id}</Badge>
                        {entry.catalogSource && <Badge size="xs" variant="outline">{entry.catalogSource}</Badge>}
                      </Group>
                      <Text size="sm" c="dimmed">{entry.description || ''}</Text>
                      <Text size="xs" c="dimmed" ff="monospace">{entry.repoUrl}</Text>
                    </div>
                    <Button
                      size="xs"
                      disabled={installedIds.has(entry.id) || submitting}
                      onClick={() => handleClone(entry.repoUrl)}
                    >
                      {installedIds.has(entry.id) ? 'Installed' : 'Clone'}
                    </Button>
                  </Group>
                </Card>
              ))}
            </Stack>
          )}
        </Tabs.Panel>
      </Tabs>

      {/* Clone Git Repo Modal */}
      <Modal opened={showClone} onClose={() => setShowClone(false)} title="Clone Component Library" centered>
        <Stack gap="md">
          <TextInput
            label="Git Repository URL"
            placeholder="https://github.com/user/obliq-engineering-core.git"
            value={cloneUrl}
            onChange={e => setCloneUrl(e.currentTarget.value)}
          />
          <Text size="xs" c="dimmed">
            Uses your local git installation and credentials (SSH keys / credential helper).
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setShowClone(false)}>Cancel</Button>
            <Button loading={submitting} disabled={!cloneUrl.trim()} onClick={() => handleClone()}>Clone</Button>
          </Group>
        </Stack>
      </Modal>

      {/* Link Local Folder Modal */}
      <Modal opened={showLink} onClose={() => setShowLink(false)} title="Link Local Component Library" centered>
        <Stack gap="md">
          <TextInput
            label="Local Directory Path"
            placeholder="/home/user/src/obliq-engineering-core"
            value={linkDir}
            onChange={e => setLinkDir(e.currentTarget.value)}
          />
          <Text size="xs" c="dimmed">
            The folder must contain obliq-library.json. Linked libraries stay in place and can be edited in Authoring Mode.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setShowLink(false)}>Cancel</Button>
            <Button loading={submitting} disabled={!linkDir.trim()} onClick={handleLink}>Link</Button>
          </Group>
        </Stack>
      </Modal>

      {/* Create New Library Modal */}
      <Modal opened={showInit} onClose={() => setShowInit(false)} title="Create New Component Library" centered>
        <Stack gap="md">
          <TextInput
            label="Directory Path"
            placeholder="/home/user/src/obliq-engineering-core"
            value={initDir}
            onChange={e => setInitDir(e.currentTarget.value)}
          />
          <TextInput
            label="Library ID (slug)"
            placeholder="obliq-engineering-core"
            value={initId}
            onChange={e => setInitId(e.currentTarget.value)}
          />
          <TextInput
            label="Display Name"
            placeholder="Engineering Core"
            value={initName}
            onChange={e => setInitName(e.currentTarget.value)}
          />
          <TextInput
            label="Description"
            placeholder="Reusable kinematics, dynamics, propulsion, and sensor components"
            value={initDesc}
            onChange={e => setInitDesc(e.currentTarget.value)}
          />
          <Checkbox
            label="Initialize Git repository (git init)"
            checked={initGit}
            onChange={e => setInitGit(e.currentTarget.checked)}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setShowInit(false)}>Cancel</Button>
            <Button loading={submitting} disabled={!initDir.trim() || !initId.trim() || !initName.trim()} onClick={handleInit}>
              Create Library
            </Button>
          </Group>
        </Stack>
      </Modal>

      {/* Add Catalog Source Modal */}
      <Modal opened={showAddCatalog} onClose={() => setShowAddCatalog(false)} title="Add Library Catalog Source" centered>
        <Stack gap="md">
          <TextInput
            label="Catalog Name"
            placeholder="Official Obliq Libraries"
            value={catName}
            onChange={e => setCatName(e.currentTarget.value)}
          />
          <TextInput
            label="Catalog JSON URL or File Path"
            placeholder="https://example.com/obliq-libraries-catalog.json"
            value={catUrl}
            onChange={e => setCatUrl(e.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setShowAddCatalog(false)}>Cancel</Button>
            <Button loading={submitting} disabled={!catUrl.trim()} onClick={handleAddCatalog}>Add</Button>
          </Group>
        </Stack>
      </Modal>
    </Container>
  )
}
