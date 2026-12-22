import { describe, expect, test, mock, beforeEach } from "bun:test"
import { NotificationDispatcher } from "../notify"
import { LinuxNotifier } from "../notify/linux"
import { MacOSNotifier } from "../notify/macos"
import type { NotificationOptions, Notifier } from "../notify/types"

describe("NotificationDispatcher", () => {
  test("initialise returns false when no backend available on unsupported platform", async () => {
    // On Linux without notify-send, should return false
    // This test will behave differently on different platforms
    const dispatcher = new NotificationDispatcher()
    const result = await dispatcher.initialise()

    // The result depends on the platform and available tools
    // We just verify it doesn't throw and returns a boolean
    expect(typeof result).toBe("boolean")
  })

  test("notify returns dismissed result when not initialised", async () => {
    // Create a dispatcher that won't have any backend
    const dispatcher = new NotificationDispatcher()

    // Force the dispatcher to think it's initialised but has no notifier
    ;(dispatcher as unknown as { initialised: boolean }).initialised = true
    ;(dispatcher as unknown as { notifier: null }).notifier = null

    const result = await dispatcher.notify({
      title: "Test",
      message: "Test message",
    })

    expect(result.action).toBe("dismissed")
    expect(result.activated).toBe(false)
  })

  test("showPermissionRequest builds correct options", async () => {
    const dispatcher = new NotificationDispatcher()
    let capturedOptions: unknown = null

    // Mock the notify method
    dispatcher.notify = mock(async (options) => {
      capturedOptions = options
      return { action: "accept", activated: true }
    }) as typeof dispatcher.notify

    await dispatcher.showPermissionRequest("Bash", "rm -rf /tmp/test", "Submarine", "com.test.app")

    expect(capturedOptions).toEqual({
      title: "Opencode Permission Request",
      subtitle: "Bash",
      message: "rm -rf /tmp/test",
      sound: "Submarine",
      actions: ["Accept", "Always", "Reject", "Dismiss"],
      activateBundleId: "com.test.app",
    })
  })

  test("showPermissionRequest truncates long commands", async () => {
    const dispatcher = new NotificationDispatcher()
    let capturedOptions: { message?: string } = {}

    dispatcher.notify = mock(async (options) => {
      capturedOptions = options
      return { action: "accept", activated: true }
    }) as typeof dispatcher.notify

    const longCommand = "x".repeat(200)
    await dispatcher.showPermissionRequest("Bash", longCommand)

    expect(capturedOptions.message?.length).toBeLessThanOrEqual(101)
    expect(capturedOptions.message?.endsWith("…")).toBe(true)
  })

  test("showSessionComplete builds correct options", async () => {
    const dispatcher = new NotificationDispatcher()
    let capturedOptions: unknown = null

    dispatcher.notify = mock(async (options) => {
      capturedOptions = options
      return { action: "dismissed", activated: false }
    }) as typeof dispatcher.notify

    await dispatcher.showSessionComplete("Task finished", "Glass", "com.test.app")

    expect(capturedOptions).toEqual({
      title: "Opencode",
      message: "Task finished",
      sound: "Glass",
      activateBundleId: "com.test.app",
    })
  })

  test("showError builds correct options", async () => {
    const dispatcher = new NotificationDispatcher()
    let capturedOptions: unknown = null

    dispatcher.notify = mock(async (options) => {
      capturedOptions = options
      return { action: "dismissed", activated: false }
    }) as typeof dispatcher.notify

    await dispatcher.showError("Something went wrong", "Basso", "com.test.app")

    expect(capturedOptions).toEqual({
      title: "Opencode Error",
      message: "Something went wrong",
      sound: "Basso",
      activateBundleId: "com.test.app",
    })
  })

  test("showQuestion builds correct options", async () => {
    const dispatcher = new NotificationDispatcher()
    let capturedOptions: unknown = null

    dispatcher.notify = mock(async (options) => {
      capturedOptions = options
      return { action: "dismissed", activated: false }
    }) as typeof dispatcher.notify

    await dispatcher.showQuestion("Which approach do you prefer?", "Submarine", "com.test.app")

    expect(capturedOptions).toEqual({
      title: "Opencode Question",
      message: "Which approach do you prefer?",
      sound: "Submarine",
      actions: ["View", "Dismiss"],
      activateBundleId: "com.test.app",
    })
  })

  describe("buttons", () => {
    /** The options each kind of popup passes to a platform's notifier. */
    const shown = async (notifier: Notifier, focusAfterAction: boolean) => {
      const dispatcher = new NotificationDispatcher()
      const seen: NotificationOptions[] = []
      notifier.notify = async (options) => {
        seen.push(options)
        return { action: "dismissed", activated: false }
      }
      Object.assign(dispatcher, { notifier, initialised: true, config: { focusAfterAction, timeout: {} } })
      await dispatcher.showPermissionRequest("Bash", "ls", "Submarine", "com.test.app")
      await dispatcher.showQuestion("Which?", "Submarine", "com.test.app")
      await dispatcher.showError("Failed", "Basso", "com.test.app")
      return seen
    }

    test("macOS dialogs get three buttons, including Reject", async () => {
      const [permission] = await shown(new MacOSNotifier(), true)
      expect(permission!.actions).toEqual(["Accept", "Reject", "Dismiss"])
    })

    test("other platforms keep Always", async () => {
      const [permission] = await shown(new LinuxNotifier(), true)
      expect(permission!.actions).toEqual(["Accept", "Always", "Reject", "Dismiss"])
    })

    test("popups offer Focus when they don't focus the terminal themselves", async () => {
      const seen = await shown(new MacOSNotifier(), false)
      expect(seen.map((options) => options.actions)).toEqual([
        ["Accept", "Reject", "Focus"],
        ["Focus", "Dismiss"],
        ["Focus", "Dismiss"],
      ])
      expect(seen.map((options) => options.activateBundleId)).toEqual([undefined, undefined, undefined])
    })
  })
})
