'use client'

import { AlertCircle, CheckCircle2, Coins, Lock, Search, Unlock, UserPlus, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { GlowingEffect } from '@/components/ui/glowEffect'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { createClient } from '@/lib/supabase/client'
import { PATREON_TIERS, type UserRole } from '@/types/core'

interface User {
  id: string
  email: string
  role: string | null
  patreon_tier: string | null
  tier_locked: boolean
  created_at: string | null
  deck_credits?: number
  roast_credits?: number
  submission_count?: number
}

const PAGE_SIZE = 50

/** `term` as a quoted regex for PostgREST `.or()`, so it matches only the text as typed. */
const literalPattern = (term: string) =>
  `"${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/["\\]/g, '\\$&')}"`

function Notice({ type, text }: { type: 'success' | 'error'; text: string }) {
  return (
    <div
      className={`p-3 rounded-lg flex items-start gap-2 ${
        type === 'success'
          ? 'bg-green-500/10 border border-green-500/20'
          : 'bg-destructive/10 border border-destructive/20'
      }`}
    >
      {type === 'success' ? (
        <CheckCircle2 className="h-5 w-5 text-green-500 mt-0.5" />
      ) : (
        <AlertCircle className="h-5 w-5 text-destructive mt-0.5" />
      )}
      <p className={`text-sm ${type === 'success' ? 'text-green-500' : 'text-destructive'}`}>
        {text}
      </p>
    </div>
  )
}

interface UserRoleManagerProps {
  currentUserRole: UserRole
}

export function UserRoleManager({ currentUserRole }: UserRoleManagerProps) {
  const [users, setUsers] = useState<User[]>([])
  const [page, setPage] = useState(0)
  const [total, setTotal] = useState(0)
  const [tierCounts, setTierCounts] = useState<Record<string, number>>({})
  // Bumped after a change, so the current page and filters are fetched again.
  const [reload, setReload] = useState(0)
  const [updating, setUpdating] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [tierFilter, setTierFilter] = useState<string | null>(null)
  const [roleFilter, setRoleFilter] = useState<string | null>(null)
  const query = useMemo(
    () => ({ searchTerm, tierFilter, roleFilter, page, reload }),
    [searchTerm, tierFilter, roleFilter, page, reload]
  )
  // The query that `users` and `total` answer; until it is the current one, they are out of date.
  const [answeredQuery, setAnsweredQuery] = useState<typeof query | null>(null)
  const loading = answeredQuery !== query
  const [message, setMessage] = useState<{
    type: 'success' | 'error'
    text: string
  } | null>(null)
  // Apart from `message`, so a failed reload does not hide the result of a change.
  const [usersError, setUsersError] = useState(false)
  const [countsError, setCountsError] = useState(false)
  const [showAddUser, setShowAddUser] = useState(false)
  const [newUserEmail, setNewUserEmail] = useState('')
  const [newUserRole, setNewUserRole] = useState('user')
  const [newUserTier, setNewUserTier] = useState('')
  const [adding, setAdding] = useState(false)
  const [creditModal, setCreditModal] = useState<{ userId: string; email: string } | null>(null)
  const [creditType, setCreditType] = useState<'deck' | 'roast'>('deck')
  const [creditAmount, setCreditAmount] = useState('1')
  const [grantingCredits, setGrantingCredits] = useState(false)
  const supabase = createClient()

  const isDeveloper = currentUserRole === 'developer'
  const availableRoles = isDeveloper
    ? ['user', 'admin', 'moderator', 'developer']
    : ['user', 'admin', 'moderator']

  useEffect(() => {
    // An answer that arrives after the query changed is dropped.
    let stale = false

    const { searchTerm, tierFilter, roleFilter, page } = query

    const load = async () => {
      let request = supabase
        .from('profiles')
        .select('id, email, role, patreon_tier, tier_locked, created_at, user_credits(credits)', {
          count: 'exact',
        })
        .order('email')
        .order('id')
        .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)
      const term = searchTerm.trim()
      if (term) {
        const pattern = literalPattern(term)
        request = request.or(`email.imatch.${pattern},moxfield_username.imatch.${pattern}`)
      }
      // A missing tier is "No Tier"; a missing role is a plain user.
      if (tierFilter === 'none') request = request.is('patreon_tier', null)
      else if (tierFilter) request = request.eq('patreon_tier', tierFilter)
      if (roleFilter === 'user') request = request.or('role.is.null,role.eq.user')
      else if (roleFilter) request = request.eq('role', roleFilter)
      const profiles = await request
      // A change can empty the last page: go back one.
      if (page > 0 && (profiles.error?.code === 'PGRST103' || profiles.data?.length === 0)) {
        if (!stale) setPage(page - 1)
        return
      }
      if (profiles.error) throw profiles.error

      // deck_submissions has no foreign key to profiles, so it cannot be embedded above.
      // shortcut: counts come from at most 1000 rows (the API cap); use a grouped view past that.
      const submissions = await supabase
        .from('deck_submissions')
        .select('user_id')
        .in(
          'user_id',
          profiles.data.map((profile) => profile.id)
        )
      if (submissions.error) throw submissions.error
      if (stale) return

      setAnsweredQuery(query)
      setUsersError(false)
      setTotal(profiles.count ?? 0)
      setUsers(
        profiles.data.map((profile) => {
          const credits = profile.user_credits?.credits as { deck?: number; roast?: number } | null
          return {
            ...profile,
            deck_credits: credits?.deck ?? 0,
            roast_credits: credits?.roast ?? 0,
            submission_count: submissions.data.filter((row) => row.user_id === profile.id).length,
          }
        })
      )
    }

    load().catch(() => {
      if (stale) return
      setAnsweredQuery(query)
      setUsersError(true)
      setTotal(0)
      setUsers([])
    })

    return () => {
      stale = true
    }
  }, [supabase, query])

  // Totals over every profile, whatever is searched or filtered.
  // biome-ignore lint/correctness/useExhaustiveDependencies(reload): counts again after a change
  useEffect(() => {
    let stale = false
    const countProfiles = () =>
      supabase.from('profiles').select('id', { count: 'exact', head: true })

    Promise.all([
      countProfiles(),
      countProfiles().is('patreon_tier', null),
      ...PATREON_TIERS.map((tier) => countProfiles().eq('patreon_tier', tier)),
    ]).then((results) => {
      if (stale) return
      const failed = results.some((result) => result.error)
      setCountsError(failed)
      if (failed) return
      const keys = ['all', 'none', ...PATREON_TIERS]
      setTierCounts(Object.fromEntries(keys.map((key, i) => [key, results[i].count ?? 0])))
    })

    return () => {
      stale = true
    }
  }, [supabase, reload])

  const filterByTier = (tier: string | null) => {
    setTierFilter(tier)
    setPage(0)
  }

  const filterByRole = (role: string | null) => {
    setRoleFilter(role)
    setPage(0)
  }

  const handleUpdateRole = async (userId: string, newRole: string) => {
    setUpdating(true)
    setMessage(null)

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      if (!session) {
        throw new Error('Not authenticated')
      }

      const response = await fetch('/api/admin/users/update-role', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ userId, role: newRole }),
      })

      const result = await response.json()

      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to update role')
      }

      setMessage({ type: 'success', text: 'Role updated successfully' })
      setReload((n) => n + 1)
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update role',
      })
    } finally {
      setUpdating(false)
    }
  }

  const handleUpdateTier = async (userId: string, newTier: string) => {
    setUpdating(true)
    setMessage(null)

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      if (!session) {
        throw new Error('Not authenticated')
      }

      const response = await fetch('/api/admin/users/update-tier', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ userId, tier: newTier === 'none' ? null : newTier }),
      })

      const result = await response.json()

      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to update tier')
      }

      setMessage({ type: 'success', text: result.message })
      setReload((n) => n + 1)
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update tier',
      })
    } finally {
      setUpdating(false)
    }
  }

  const handleUnlockTier = async (userId: string) => {
    setUpdating(true)
    setMessage(null)

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      if (!session) {
        throw new Error('Not authenticated')
      }

      const response = await fetch('/api/admin/users/unlock-tier', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ userId }),
      })

      const result = await response.json()

      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to unlock tier')
      }

      setMessage({ type: 'success', text: result.message })
      setReload((n) => n + 1)
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to unlock tier',
      })
    } finally {
      setUpdating(false)
    }
  }

  const handleGrantCredits = async () => {
    if (!creditModal) return

    setGrantingCredits(true)
    setMessage(null)

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      if (!session) {
        throw new Error('Not authenticated')
      }

      const response = await fetch('/api/admin/users/grant-credits', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          userId: creditModal.userId,
          creditType,
          amount: parseInt(creditAmount, 10),
        }),
      })

      const result = await response.json()

      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to grant credits')
      }

      setMessage({ type: 'success', text: result.message })
      setCreditModal(null)
      setCreditAmount('1')
      setReload((n) => n + 1)
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to grant credits',
      })
    } finally {
      setGrantingCredits(false)
    }
  }

  const handleAddUser = async () => {
    if (!newUserEmail.trim()) {
      setMessage({ type: 'error', text: 'Email is required' })
      return
    }

    setAdding(true)
    setMessage(null)

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      if (!session) {
        throw new Error('Not authenticated')
      }

      const response = await fetch('/api/admin/users/add', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          email: newUserEmail.trim(),
          role: newUserRole,
          patreonTier: newUserTier.trim() || null,
        }),
      })

      const result = await response.json()

      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to add user')
      }

      const successMessage = result.data.passwordResetSent
        ? 'User added successfully! Password reset email sent.'
        : 'User added successfully! Note: Password reset email may have failed.'

      setMessage({ type: 'success', text: successMessage })
      setNewUserEmail('')
      setNewUserRole('user')
      setNewUserTier('')
      setShowAddUser(false)
      setReload((n) => n + 1)
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to add user',
      })
    } finally {
      setAdding(false)
    }
  }

  // Background color based on Patreon tier
  const getTierBackground = (tier: string | null): string => {
    switch (tier) {
      case 'Citizen':
        return 'bg-blue-500/10'
      case 'Knight':
        return 'bg-amber-500/10'
      case 'Emissary':
        return 'bg-emerald-500/10'
      case 'Duke':
        return 'bg-purple-500/10'
      case 'Wizard':
        return 'bg-cyan-500/10'
      case 'ArchMage':
        return 'bg-rose-500/10'
      default:
        return ''
    }
  }

  // Border color based on role
  const getRoleBorder = (role: string | null): string => {
    switch (role) {
      case 'admin':
        return 'border-red-500/50'
      case 'moderator':
        return 'border-amber-500/50'
      case 'developer':
        return 'border-purple-500/50'
      default:
        return 'border-border/30'
    }
  }

  // Button styles for tier filters
  const getTierButtonStyle = (tier: string, isActive: boolean): string => {
    const styles: Record<string, { active: string; inactive: string }> = {
      Citizen: {
        active:
          'bg-blue-500/30 text-blue-300 !ring-2 !ring-blue-400 border-transparent font-semibold',
        inactive: 'bg-blue-500/20 hover:bg-blue-500/30 text-blue-400 border-blue-500/40',
      },
      Knight: {
        active:
          'bg-amber-500/30 text-amber-300 !ring-2 !ring-amber-400 border-transparent font-semibold',
        inactive: 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 border-amber-500/40',
      },
      Emissary: {
        active:
          'bg-emerald-500/30 text-emerald-300 !ring-2 !ring-emerald-400 border-transparent font-semibold',
        inactive:
          'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-400 border-emerald-500/40',
      },
      Duke: {
        active:
          'bg-purple-500/30 text-purple-300 !ring-2 !ring-purple-400 border-transparent font-semibold',
        inactive: 'bg-purple-500/20 hover:bg-purple-500/30 text-purple-400 border-purple-500/40',
      },
      Wizard: {
        active:
          'bg-cyan-500/30 text-cyan-300 !ring-2 !ring-cyan-400 border-transparent font-semibold',
        inactive: 'bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-400 border-cyan-500/40',
      },
      ArchMage: {
        active:
          'bg-rose-500/30 text-rose-300 !ring-2 !ring-rose-400 border-transparent font-semibold',
        inactive: 'bg-rose-500/20 hover:bg-rose-500/30 text-rose-400 border-rose-500/40',
      },
      none: {
        active:
          'bg-gray-500/30 text-gray-300 !ring-2 !ring-gray-400 border-transparent font-semibold',
        inactive: 'bg-gray-500/20 hover:bg-gray-500/30 text-gray-400 border-gray-500/40',
      },
    }
    return styles[tier]?.[isActive ? 'active' : 'inactive'] || ''
  }

  // Button styles for role filters
  const getRoleButtonStyle = (role: string, isActive: boolean): string => {
    const styles: Record<string, { active: string; inactive: string }> = {
      admin: {
        active: 'bg-red-500/30 text-red-300 !ring-2 !ring-red-400 border-transparent font-semibold',
        inactive: 'bg-red-500/20 hover:bg-red-500/30 text-red-400 border-red-500/40',
      },
      moderator: {
        active:
          'bg-amber-500/30 text-amber-300 !ring-2 !ring-amber-400 border-transparent font-semibold',
        inactive: 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 border-amber-500/40',
      },
      developer: {
        active:
          'bg-purple-500/30 text-purple-300 !ring-2 !ring-purple-400 border-transparent font-semibold',
        inactive: 'bg-purple-500/20 hover:bg-purple-500/30 text-purple-400 border-purple-500/40',
      },
      user: {
        active:
          'bg-gray-500/30 text-gray-300 !ring-2 !ring-gray-400 border-transparent font-semibold',
        inactive: '',
      },
    }
    return styles[role]?.[isActive ? 'active' : 'inactive'] || ''
  }

  return (
    <div className="space-y-4 col-span-full">
      {/* Search and Controls */}
      <div className="space-y-4">
        {message && <Notice {...message} />}
        {usersError && <Notice type="error" text="Failed to load users" />}
        {countsError && <Notice type="error" text="Failed to load tier counts" />}

        <div className="flex items-center gap-2">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search users by email or Moxfield username..."
              aria-label="Search users by email or Moxfield username"
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value)
                setPage(0)
              }}
              className="pl-9 pr-9"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('')
                  setPage(0)
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <Button
            onClick={() => {
              if (!showAddUser && searchTerm.trim()) {
                setNewUserEmail(searchTerm.trim())
              }
              setShowAddUser(!showAddUser)
            }}
            className="btn-tinted-primary"
          >
            {showAddUser ? (
              <>
                <X className="h-4 w-4 mr-2" />
                Cancel
              </>
            ) : (
              <>
                <UserPlus className="h-4 w-4 mr-2" />
                Add User
              </>
            )}
          </Button>
        </div>

        {/* Tier Filter Buttons */}
        <div className="flex flex-wrap gap-2">
          <Button
            variant={tierFilter === null ? 'default' : 'outline'}
            size="sm"
            onClick={() => filterByTier(null)}
          >
            All ({tierCounts.all || 0})
          </Button>
          {PATREON_TIERS.map((tier) => (
            <Button
              key={tier}
              variant="outline"
              size="sm"
              onClick={() => filterByTier(tierFilter === tier ? null : tier)}
              className={getTierButtonStyle(tier, tierFilter === tier)}
            >
              {tier} ({tierCounts[tier] || 0})
            </Button>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() => filterByTier(tierFilter === 'none' ? null : 'none')}
            className={getTierButtonStyle('none', tierFilter === 'none')}
          >
            No Tier ({tierCounts.none || 0})
          </Button>
        </div>

        {/* Role Filter */}
        <div className="flex flex-wrap gap-2">
          <span className="text-xs text-muted-foreground self-center mr-2">Role:</span>
          <Button
            variant={roleFilter === null ? 'default' : 'outline'}
            size="sm"
            onClick={() => filterByRole(null)}
          >
            All
          </Button>
          {availableRoles.map((role) => (
            <Button
              key={role}
              variant="outline"
              size="sm"
              onClick={() => filterByRole(roleFilter === role ? null : role)}
              className={getRoleButtonStyle(role, roleFilter === role)}
            >
              {role.charAt(0).toUpperCase() + role.slice(1)}
            </Button>
          ))}
        </div>
      </div>

      {showAddUser && (
        <Card className="border-tinted bg-card-tinted">
          <CardContent className="pt-6 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-user-email">Email</Label>
              <Input
                id="new-user-email"
                type="email"
                placeholder="user@example.com"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="new-user-role">Role</Label>
              <Select value={newUserRole} onValueChange={setNewUserRole}>
                <SelectTrigger id="new-user-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {availableRoles.map((role) => (
                    <SelectItem key={role} value={role}>
                      {role.charAt(0).toUpperCase() + role.slice(1)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="new-user-tier">Patreon Tier (Optional)</Label>
              <Select
                value={newUserTier || 'none'}
                onValueChange={(val) => setNewUserTier(val === 'none' ? '' : val)}
              >
                <SelectTrigger id="new-user-tier">
                  <SelectValue placeholder="None" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {PATREON_TIERS.map((tier) => (
                    <SelectItem key={tier} value={tier}>
                      {tier}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button
              onClick={handleAddUser}
              disabled={adding || !newUserEmail.trim()}
              className="w-full btn-tinted-primary"
            >
              {adding ? (
                <>
                  <div className="h-4 w-4 mr-2 border-2 border-current border-t-transparent rounded-full animate-spin" />
                  Adding User...
                </>
              ) : (
                <>
                  <UserPlus className="h-4 w-4 mr-2" />
                  Add User
                </>
              )}
            </Button>
          </CardContent>
        </Card>
      )}

      {total > 0 && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            {loading
              ? 'Loading users...'
              : `Showing ${page * PAGE_SIZE + 1}–${page * PAGE_SIZE + users.length} of ${total} users`}
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage(page - 1)}
              disabled={loading || page === 0}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage(page + 1)}
              disabled={loading || (page + 1) * PAGE_SIZE >= total}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {loading && users.length === 0 ? (
        <div className="relative rounded-2xl border p-2 md:rounded-3xl md:p-3">
          <GlowingEffect
            blur={0}
            borderWidth={3}
            spread={80}
            glow={true}
            disabled={false}
            proximity={64}
            inactiveZone={0.01}
          />
          <Card className="card-glass border-0 p-8 relative">
            <div className="text-center text-muted-foreground">Loading users...</div>
          </Card>
        </div>
      ) : usersError ? null : users.length === 0 ? (
        <div className="relative rounded-2xl border p-2 md:rounded-3xl md:p-3">
          <GlowingEffect
            blur={0}
            borderWidth={3}
            spread={80}
            glow={true}
            disabled={false}
            proximity={64}
            inactiveZone={0.01}
          />
          <Card className="card-glass border-0 p-8 relative">
            <div className="text-center text-muted-foreground">
              {searchTerm.trim() || tierFilter || roleFilter
                ? 'No users found matching your filters'
                : 'No users found'}
            </div>
          </Card>
        </div>
      ) : (
        <div
          className={`grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 ${loading ? 'opacity-60' : ''}`}
        >
          {users.map((user) => (
            <div key={user.id} className="relative rounded-2xl">
              <GlowingEffect
                blur={0}
                borderWidth={3}
                spread={80}
                glow={true}
                disabled={false}
                proximity={64}
                inactiveZone={0.01}
              />
              <Card
                className={`border relative h-full ${getTierBackground(user.patreon_tier)} ${getRoleBorder(user.role)}`}
              >
                <CardContent className="p-4 flex flex-col h-full">
                  <div className="flex-1">
                    <p className="font-medium truncate text-sm">{user.email}</p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-xs text-muted-foreground">
                      <span>
                        Joined:{' '}
                        {user.created_at
                          ? new Date(user.created_at).toLocaleDateString()
                          : 'Unknown'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 mt-3">
                    <div className="flex-1 flex items-center gap-1">
                      <Select
                        value={user.patreon_tier || 'none'}
                        onValueChange={(newTier) => handleUpdateTier(user.id, newTier)}
                        disabled={updating || loading}
                      >
                        <SelectTrigger className="flex-1 h-8 text-xs">
                          <SelectValue placeholder="Tier" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">No Tier</SelectItem>
                          {PATREON_TIERS.map((tier) => (
                            <SelectItem key={tier} value={tier}>
                              {tier}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {user.tier_locked ? (
                        <button
                          type="button"
                          title="Tier locked - click to unlock (will sync from Patreon on next login)"
                          onClick={() => handleUnlockTier(user.id)}
                          disabled={updating || loading}
                          className="p-1 text-amber-400 hover:text-amber-300 disabled:opacity-50"
                        >
                          <Lock className="h-4 w-4" />
                        </button>
                      ) : (
                        <span
                          title="Tier unlocked - syncs from Patreon"
                          className="p-1 text-muted-foreground/40"
                        >
                          <Unlock className="h-4 w-4" />
                        </span>
                      )}
                    </div>
                    <Select
                      value={user.role || 'user'}
                      onValueChange={(newRole) => handleUpdateRole(user.id, newRole)}
                      disabled={updating || loading}
                    >
                      <SelectTrigger className="flex-1 h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {availableRoles.map((role) => (
                          <SelectItem key={role} value={role}>
                            {role.charAt(0).toUpperCase() + role.slice(1)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-3 mt-3 border-t border-border/50 text-xs text-muted-foreground">
                    <div className="flex items-center gap-4">
                      <span>Deck: {user.deck_credits ?? 0}</span>
                      <span>Roast: {user.roast_credits ?? 0}</span>
                      <span>Subs: {user.submission_count ?? 0}</span>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 text-xs px-2"
                      onClick={() => setCreditModal({ userId: user.id, email: user.email })}
                      disabled={updating || loading}
                      aria-label={`Grant credits to ${user.email}`}
                    >
                      <Coins className="h-3 w-3" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          ))}
        </div>
      )}

      <div className="p-3 bg-muted/30 rounded-lg">
        <p className="text-xs text-muted-foreground">
          Note: User role changes may take a few minutes to propagate throughout the system.
        </p>
      </div>

      {creditModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <Card className="w-full max-w-md mx-4 border-tinted bg-card">
            <CardContent className="pt-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-semibold">Grant Credits</h3>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setCreditModal(null)
                    setCreditAmount('1')
                  }}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>

              <p className="text-sm text-muted-foreground">
                Granting credits to: <strong>{creditModal.email}</strong>
              </p>

              <div className="space-y-2">
                <Label htmlFor="credit-type">Credit Type</Label>
                <Select
                  value={creditType}
                  onValueChange={(v) => setCreditType(v as 'deck' | 'roast')}
                >
                  <SelectTrigger id="credit-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="deck">Deck Credits</SelectItem>
                    <SelectItem value="roast">Roast Credits</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="credit-amount">Amount (use negative to remove)</Label>
                <Input
                  id="credit-amount"
                  type="number"
                  min="-100"
                  max="100"
                  value={creditAmount}
                  onChange={(e) => setCreditAmount(e.target.value)}
                  placeholder="1"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <Button
                  variant="outline"
                  className="flex-1"
                  onClick={() => {
                    setCreditModal(null)
                    setCreditAmount('1')
                  }}
                >
                  Cancel
                </Button>
                <Button
                  className="flex-1 btn-tinted-primary"
                  onClick={handleGrantCredits}
                  disabled={grantingCredits || !creditAmount}
                >
                  {grantingCredits ? (
                    <div className="h-4 w-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <>
                      <Coins className="h-4 w-4 mr-2" />
                      Grant Credits
                    </>
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  )
}
