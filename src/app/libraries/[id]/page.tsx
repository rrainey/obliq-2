'use client'

import { use, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Container,
  Title,
  Text,
  Group,
  Stack,
  Button,
  Badge,
  Paper,
  Table,
  TextInput,
  Modal,
  Textarea,
  Switch,
  Loader,
  Center,
  Alert,
  ActionIcon,
  Tooltip,
  Code,
  Card,
  SimpleGrid,
  Divider,
  Anchor,
} from '@mantine/core'
import { notifications } from '@mantine/notifications'
import {
  IconArrowLeft,
  IconPlus,
  IconPlayerPlay,
  IconRefresh,
  IconGitBranch,
  IconGitCommit,
  IconEdit,
  IconTrash,
  IconExternalLink,
  IconCheck,
  IconX,
  IconAlertTriangle,
  IconSearch,
  IconPackage,
} from '@tabler/icons-react'
import {
  libraryApi,
  type LibraryDetailResponse,
  type LibraryTestRunResponse,
} from '@/lib/libraryApi'

export default function LibraryWorkspacePage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = use(params)
  const router = useRouter()

  const [detail, setDetail] = useState<LibraryDetailResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')

  // Test run state
  const [runningTests, setRunningTests] = useState(false)
  const [runningComponentId, setRunningComponentId] = useState<string | null>(null)
  const [testRun, setTestRun] = useState<LibraryTestRunResponse | null>(null)
  const [openingBench, setOpeningBench] = useState<string | null>(null)

  // Fetch updates state
  const [fetching, setFetching] = useState(false)

  // New component modal
  const [newOpen, setNewOpen] = useState(false)
  const [newId, setNewId] = useState('')
  const [newName, setNewName] = useState('')
  const [newCategory, setNewCategory] = useState('General')
  const [newIcon, setNewIcon] = useState('◈')
  const [newDescription, setNewDescription] = useState('')
  const [createStarterTest, setCreateStarterTest] = useState(true)
  const [creating, setCreating] = useState(false)

  const loadDetail = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await libraryApi.get(id)
      setDetail(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load library')
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    loadDetail()
  }, [loadDetail])

  const handleFetch = async () => {
    setFetching(true)
    try {
      await libraryApi.fetchUpdates(id)
      notifications.show({
        title: 'Library updated',
        message: 'Fetched latest commits and tags from remote.',
        color: 'green',
      })
      await loadDetail()
    } catch (err) {
      notifications.show({
        title: 'Fetch failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setFetching(false)
    }
  }

  const handleToggleLiveOverride = async (checked: boolean) => {
    try {
      await libraryApi.updateFlags(id, { live_override: checked })
      await loadDetail()
      notifications.show({
        title: checked ? 'Live Override Enabled' : 'Live Override Disabled',
        message: checked
          ? 'Models will build from local working-tree edits (marked dirty in manifests).'
          : 'Models will build from pinned commits and embedded snapshots.',
        color: checked ? 'orange' : 'blue',
      })
    } catch (err) {
      notifications.show({
        title: 'Update failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    }
  }

  const handleRunTests = async (componentId?: string) => {
    setRunningTests(true)
    setRunningComponentId(componentId ?? null)
    try {
      const res = await libraryApi.runTests(id, componentId ? { componentId } : {})
      setTestRun(res)
      const allPass = res.summary.failed === 0 && res.summary.errors === 0
      notifications.show({
        title: allPass ? 'Component tests passed' : 'Component tests had failures',
        message: `${res.summary.passed}/${res.summary.total} passed, ${res.summary.failed} failed, ${res.summary.errors} errors.`,
        color: allPass ? 'green' : 'red',
      })
    } catch (err) {
      notifications.show({
        title: 'Test run failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setRunningTests(false)
      setRunningComponentId(null)
    }
  }

  const handleOpenBenchInEditor = async (filePath: string, name: string) => {
    setOpeningBench(filePath)
    try {
      const res = await libraryApi.openTestBenchInEditor(id, filePath, name)
      window.open(`/models/${encodeURIComponent(res.modelId)}`, '_blank', 'noopener')
    } catch (err) {
      notifications.show({
        title: 'Could not open test bench',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setOpeningBench(null)
    }
  }

  const handleCreateComponent = async () => {
    const cleanId = newId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_')
    if (!cleanId) {
      notifications.show({
        title: 'Component ID required',
        message: 'Enter a valid identifier such as bldc_motor or pid_controller.',
        color: 'red',
      })
      return
    }
    setCreating(true)
    try {
      await libraryApi.createComponent(id, {
        id: cleanId,
        name: newName.trim() || cleanId,
        category: newCategory.trim() || 'General',
        icon: newIcon.trim() || '◈',
        description: newDescription.trim(),
        createStarterTest,
      })
      setNewOpen(false)
      setNewId('')
      setNewName('')
      setNewDescription('')
      notifications.show({
        title: 'Component created',
        message: `Created "${cleanId}" in ${id}.`,
        color: 'green',
      })
      router.push(`/libraries/${encodeURIComponent(id)}/components/${encodeURIComponent(cleanId)}`)
    } catch (err) {
      notifications.show({
        title: 'Create failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setCreating(false)
    }
  }

  const handleDeleteComponent = async (cid: string, name: string) => {
    if (!window.confirm(`Delete component "${name}" (${cid}) from this library?`)) return
    try {
      await libraryApi.deleteComponent(id, cid)
      notifications.show({
        title: 'Component deleted',
        message: `Removed "${cid}" from ${id}.`,
        color: 'blue',
      })
      await loadDetail()
    } catch (err) {
      notifications.show({
        title: 'Delete failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    }
  }

  if (loading) {
    return (
      <Center h="60vh">
        <Stack align="center">
          <Loader size="lg" />
          <Text c="dimmed">Loading library workspace…</Text>
        </Stack>
      </Center>
    )
  }

  if (error || !detail) {
    return (
      <Container size="md" py="xl">
        <Alert color="red" title="Could not load library">
          {error || 'Library not found.'}
        </Alert>
        <Button mt="md" component={Link} href="/libraries" leftSection={<IconArrowLeft size={16} />}>
          Back to Libraries
        </Button>
      </Container>
    )
  }

  const { library, components, dependents } = detail
  const git = library.gitStatus
  const isEditable = library.source_kind === 'local'
  const query = search.trim().toLowerCase()
  const filteredComponents = components.filter(
    (c) =>
      !query ||
      c.name.toLowerCase().includes(query) ||
      c.id.toLowerCase().includes(query) ||
      c.category.toLowerCase().includes(query) ||
      c.description.toLowerCase().includes(query)
  )

  return (
    <Container size="xl" py="lg">
      <Stack gap="lg">
        {/* Top Header */}
        <Group justify="space-between" align="flex-start" wrap="wrap">
          <Stack gap={4}>
            <Group gap="xs">
              <Button
                component={Link}
                href="/libraries"
                variant="subtle"
                size="xs"
                leftSection={<IconArrowLeft size={14} />}
              >
                Libraries
              </Button>
              <Badge color={library.source_kind === 'local' ? 'teal' : 'blue'} variant="light">
                {library.source_kind === 'local' ? 'Local Linked' : 'Git Clone'}
              </Badge>
              {library.live_override && (
                <Badge color="orange" variant="filled">
                  Live Override Active
                </Badge>
              )}
            </Group>
            <Title order={2}>{library.name}</Title>
            {library.description && (
              <Text size="sm" c="dimmed">
                {library.description}
              </Text>
            )}
          </Stack>

          <Group gap="xs">
            {library.source_kind === 'git' && (
              <Button
                variant="default"
                leftSection={<IconRefresh size={16} />}
                loading={fetching}
                onClick={handleFetch}
              >
                Fetch Updates
              </Button>
            )}
            <Button
              variant="light"
              color="green"
              leftSection={<IconPlayerPlay size={16} />}
              loading={runningTests && runningComponentId === null}
              onClick={() => handleRunTests()}
            >
              Run All Library Tests
            </Button>
            {isEditable && (
              <Button
                leftSection={<IconPlus size={16} />}
                onClick={() => setNewOpen(true)}
              >
                New Component
              </Button>
            )}
          </Group>
        </Group>

        {/* Read-only Git Status Bar */}
        <Paper withBorder p="sm" radius="md">
          <Group justify="space-between" wrap="wrap" gap="md">
            <Group gap="md" wrap="wrap">
              <Group gap={6}>
                <IconGitBranch size={16} />
                <Text size="sm" fw={500}>
                  {git?.isGitRepo ? git.branch || 'detached HEAD' : 'Not a Git repository'}
                </Text>
              </Group>
              {git?.headCommit && (
                <Group gap={6}>
                  <IconGitCommit size={16} />
                  <Code>{git.headCommit.slice(0, 10)}</Code>
                </Group>
              )}
              {git?.isGitRepo && (
                <Tooltip
                  label={
                    git.dirty && git.dirtyFiles.length > 0
                      ? `Uncommitted changes: ${git.dirtyFiles.join(', ')}`
                      : 'Working tree is clean'
                  }
                >
                  <Badge color={git.dirty ? 'orange' : 'green'} variant="light">
                    {git.dirty ? `dirty (${git.dirtyFiles.length} file${git.dirtyFiles.length === 1 ? '' : 's'})` : 'clean'}
                  </Badge>
                </Tooltip>
              )}
              {git?.tags?.slice(0, 3).map((tag) => (
                <Badge key={tag} color="violet" variant="outline" size="sm">
                  {tag}
                </Badge>
              ))}
              <Text size="xs" c="dimmed" ff="monospace">
                {library.local_path}
              </Text>
            </Group>

            <Group gap="md">
              {isEditable && (
                <Switch
                  size="xs"
                  color="orange"
                  label="Live Override"
                  checked={library.live_override}
                  onChange={(e) => handleToggleLiveOverride(e.currentTarget.checked)}
                />
              )}
              <Text size="xs" c="dimmed">
                Run <Code>git commit</Code> / <Code>git tag</Code> / <Code>git push</Code> in your terminal to publish versions.
              </Text>
            </Group>
          </Group>
        </Paper>

        {!isEditable && (
          <Alert color="blue" icon={<IconPackage size={16} />}>
            This library is a managed Git clone and is read-only in the UI. To author or edit components, clone the repository locally and link it via <strong>Link Local Folder</strong>.
          </Alert>
        )}

        {/* Native Test Results Panel */}
        {testRun && (
          <Paper withBorder p="md" radius="md">
            <Group justify="space-between" mb="sm">
              <Group gap="xs">
                <Text fw={600}>Native Test Results</Text>
                <Badge color="green" variant="light">
                  {testRun.summary.passed} passed
                </Badge>
                {testRun.summary.failed > 0 && (
                  <Badge color="red" variant="filled">
                    {testRun.summary.failed} failed
                  </Badge>
                )}
                {testRun.summary.errors > 0 && (
                  <Badge color="orange" variant="filled">
                    {testRun.summary.errors} errors
                  </Badge>
                )}
                {testRun.summary.noTests > 0 && (
                  <Badge color="gray" variant="light">
                    {testRun.summary.noTests} no asserts
                  </Badge>
                )}
              </Group>
              <Button size="xs" variant="subtle" onClick={() => setTestRun(null)}>
                Dismiss
              </Button>
            </Group>

            {testRun.results.length === 0 ? (
              <Text size="sm" c="dimmed">
                No test benches found for this library.
              </Text>
            ) : (
              <Table withTableBorder striped fz="xs">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Component</Table.Th>
                    <Table.Th>Test Bench</Table.Th>
                    <Table.Th>Status</Table.Th>
                    <Table.Th>Asserts</Table.Th>
                    <Table.Th>Details</Table.Th>
                    <Table.Th w={170}>Inspect</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {testRun.results.map((r) => {
                    const status = r.report.status
                    const color =
                      status === 'passed'
                        ? 'green'
                        : status === 'failed'
                        ? 'red'
                        : status === 'error'
                        ? 'orange'
                        : 'gray'
                    const failedAsserts = (r.report.asserts || []).filter((a) => a.status !== 'passed')
                    return (
                      <Table.Tr key={`${r.componentId}:${r.testId}`}>
                        <Table.Td ff="monospace">{r.componentId}</Table.Td>
                        <Table.Td>{r.testName}</Table.Td>
                        <Table.Td>
                          <Badge
                            size="xs"
                            color={color}
                            leftSection={
                              status === 'passed' ? (
                                <IconCheck size={10} />
                              ) : status === 'failed' || status === 'error' ? (
                                <IconX size={10} />
                              ) : undefined
                            }
                          >
                            {status}
                          </Badge>
                        </Table.Td>
                        <Table.Td>
                          {r.report.asserts
                            ? `${r.report.asserts.filter((a) => a.status === 'passed').length}/${r.report.asserts.length}`
                            : '—'}
                        </Table.Td>
                        <Table.Td>
                          {r.report.error ? (
                            <Text size="xs" c="red">
                              {r.report.error}
                            </Text>
                          ) : failedAsserts.length > 0 ? (
                            <Stack gap={2}>
                              {failedAsserts.map((fa) => (
                                <Text key={fa.blockId} size="xs" c="red">
                                  {fa.name}: failed {fa.failures}×{fa.firstFailTime !== null ? ` (first at t=${fa.firstFailTime.toFixed(4)}s)` : ''}
                                </Text>
                              ))}
                            </Stack>
                          ) : (
                            <Text size="xs" c="dimmed">
                              {r.report.elapsedMs} ms
                            </Text>
                          )}
                        </Table.Td>
                        <Table.Td>
                          <Button
                            size="compact-xs"
                            variant="default"
                            leftSection={<IconExternalLink size={12} />}
                            loading={openingBench === r.filePath}
                            onClick={() => handleOpenBenchInEditor(r.filePath, `${r.componentId} — ${r.testName}`)}
                          >
                            Open in Editor (WASM)
                          </Button>
                        </Table.Td>
                      </Table.Tr>
                    )
                  })}
                </Table.Tbody>
              </Table>
            )}
          </Paper>
        )}

        {/* Components Table */}
        <Paper withBorder p="md" radius="md">
          <Group justify="space-between" mb="md" wrap="wrap">
            <Text fw={600}>Components ({components.length})</Text>
            <TextInput
              placeholder="Filter components…"
              leftSection={<IconSearch size={14} />}
              size="xs"
              w={260}
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
            />
          </Group>

          {filteredComponents.length === 0 ? (
            <Center py="xl">
              <Stack align="center" gap="xs">
                <Text c="dimmed" size="sm">
                  {components.length === 0 ? 'This library has no components yet.' : 'No components match your search.'}
                </Text>
                {isEditable && components.length === 0 && (
                  <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setNewOpen(true)}>
                    Create First Component
                  </Button>
                )}
              </Stack>
            </Center>
          ) : (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Component</Table.Th>
                  <Table.Th>Category</Table.Th>
                  <Table.Th>Interface</Table.Th>
                  <Table.Th>Params</Table.Th>
                  <Table.Th>Tests</Table.Th>
                  <Table.Th w={210}>Actions</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {filteredComponents.map((comp) => (
                  <Table.Tr key={comp.id}>
                    <Table.Td>
                      <Group gap="xs" wrap="nowrap">
                        <Badge color="violet" variant="light" size="sm">
                          {comp.icon || '◈'}
                        </Badge>
                        <div>
                          <Group gap={6}>
                            <Anchor
                              component={Link}
                              href={`/libraries/${encodeURIComponent(id)}/components/${encodeURIComponent(comp.id)}`}
                              fw={600}
                              size="sm"
                            >
                              {comp.name}
                            </Anchor>
                            <Code fz="xs">{comp.id}</Code>
                            {comp.deprecated && (
                              <Badge size="xs" color="yellow" variant="light">
                                deprecated
                              </Badge>
                            )}
                          </Group>
                          {comp.description && (
                            <Text size="xs" c="dimmed" lineClamp={1}>
                              {comp.description}
                            </Text>
                          )}
                        </div>
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      <Badge size="xs" variant="outline" color="gray">
                        {comp.category}
                      </Badge>
                    </Table.Td>
                    <Table.Td>
                      <Text size="xs">
                        {comp.inputPortSpecs.length} in · {comp.outputPortSpecs.length} out
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="xs">{comp.parameters.length}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Badge size="xs" variant="light" color={comp.testsCount > 0 ? 'green' : 'gray'}>
                        {comp.testsCount}
                      </Badge>
                    </Table.Td>
                    <Table.Td>
                      <Group gap={6} wrap="nowrap">
                        <Button
                          component={Link}
                          href={`/libraries/${encodeURIComponent(id)}/components/${encodeURIComponent(comp.id)}`}
                          size="compact-xs"
                          variant="light"
                          leftSection={<IconEdit size={12} />}
                        >
                          {isEditable ? 'Edit' : 'Inspect'}
                        </Button>
                        <Button
                          size="compact-xs"
                          variant="default"
                          leftSection={<IconPlayerPlay size={12} />}
                          loading={runningTests && runningComponentId === comp.id}
                          onClick={() => handleRunTests(comp.id)}
                        >
                          Test
                        </Button>
                        {isEditable && (
                          <Tooltip label="Delete component">
                            <ActionIcon
                              size="sm"
                              color="red"
                              variant="subtle"
                              onClick={() => handleDeleteComponent(comp.id, comp.name)}
                            >
                              <IconTrash size={14} />
                            </ActionIcon>
                          </Tooltip>
                        )}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Paper>

        {/* Dependent Models */}
        <Paper withBorder p="md" radius="md">
          <Text fw={600} mb="sm">
            Dependent Local Models ({dependents.length})
          </Text>
          {dependents.length === 0 ? (
            <Text size="xs" c="dimmed">
              No saved local models currently reference components from this library.
            </Text>
          ) : (
            <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="sm">
              {dependents.map((dep) => (
                <Card key={dep.modelId} withBorder padding="sm">
                  <Group justify="space-between" mb={4}>
                    <Anchor component={Link} href={`/models/${encodeURIComponent(dep.modelId)}`} fw={600} size="sm">
                      {dep.modelName}
                    </Anchor>
                    <IconExternalLink size={14} />
                  </Group>
                  <Group gap={4} wrap="wrap">
                    {dep.components.map((c) => (
                      <Badge key={c} size="xs" variant="light" color="violet">
                        {c}
                      </Badge>
                    ))}
                  </Group>
                </Card>
              ))}
            </SimpleGrid>
          )}
        </Paper>
      </Stack>

      {/* New Component Modal */}
      <Modal
        opened={newOpen}
        onClose={() => setNewOpen(false)}
        title="New Library Component"
      >
        <Stack gap="sm">
          <TextInput
            label="Component ID"
            description="Lowercase slug used in folder paths and externalRef"
            placeholder="e.g. bldc_motor"
            required
            value={newId}
            onChange={(e) => setNewId(e.currentTarget.value)}
          />
          <TextInput
            label="Display Name"
            placeholder="e.g. BLDC Motor"
            value={newName}
            onChange={(e) => setNewName(e.currentTarget.value)}
          />
          <Group grow>
            <TextInput
              label="Category"
              placeholder="e.g. Propulsion"
              value={newCategory}
              onChange={(e) => setNewCategory(e.currentTarget.value)}
            />
            <TextInput
              label="Icon (1-3 chars)"
              placeholder="◈"
              value={newIcon}
              onChange={(e) => setNewIcon(e.currentTarget.value)}
            />
          </Group>
          <Textarea
            label="Description"
            placeholder="Brief engineering summary of what this component models"
            minRows={2}
            value={newDescription}
            onChange={(e) => setNewDescription(e.currentTarget.value)}
          />
          <Switch
            label="Create starter Assert test bench"
            checked={createStarterTest}
            onChange={(e) => setCreateStarterTest(e.currentTarget.checked)}
          />
          <Divider />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setNewOpen(false)}>
              Cancel
            </Button>
            <Button loading={creating} onClick={handleCreateComponent}>
              Create Component
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Container>
  )
}
