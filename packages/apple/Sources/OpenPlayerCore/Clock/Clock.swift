import Dispatch
import Foundation

/// Clocks (§S1 interval measurement, §S19.2 "Virtual clock"; port of packages/js/core/src/clock/virtual-clock.ts and the
/// Kotlin `Clock.kt`).
///
/// The core never reads a platform clock: it receives a ``Clock``. Production wraps the platform's monotonic clock and
/// timers (``RealClock``); the conformance harness uses ``VirtualClock``, whose time moves only with `advance()`.
@MainActor
public protocol Clock: AnyObject {
    /// Monotonic milliseconds (arbitrary origin).
    func now() -> Double
    /// Wall-clock epoch milliseconds.
    func wallNow() -> Double
    /// Runs `fn` after `delayMs` (a non-finite or negative delay counts as 0).
    @discardableResult
    func setTimer(_ delayMs: Double, _ fn: @escaping @MainActor () -> Void) -> Int
    func clearTimer(_ handle: Int)
}

extension Clock {
    /// Suspends until `ms` have passed on this clock (virtual time under the harness). Cancelling the task clears the
    /// timer and throws `CancellationError`, as a cancelled Kotlin `delay` does.
    public func sleep(_ ms: Double) async throws {
        try await PlayerLoop.main.suspend { (r: Resumer<Void>) in
            let h = self.setTimer(ms) { r.resume(.success(())) }
            r.onCancel { self.clearTimer(h) }
        }
    }
}

/// Thrown by ``raceTimeout(_:_:_:_:)`` when the timer wins.
public struct ClockTimeoutError: Error, CustomStringConvertible {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var description: String { message }
}

/// `Promise.race([work, timer])` on a ``Clock``: runs `block` and fails with ``ClockTimeoutError`` when `ms` pass first;
/// the block is then cancelled. The block starts at once (synchronously until it first suspends), like a JavaScript
/// async call.
@MainActor
public func raceTimeout<T>(_ clock: Clock, _ ms: Double, _ message: String, _ block: @escaping @MainActor () async throws -> T) async throws -> T {
    let result = Deferred<T>()
    let job = PlayerLoop.main.launchImmediate {
        do {
            result.complete(try await block())
        } catch {
            result.fail(error)
        }
    }
    let h = clock.setTimer(ms) { result.fail(ClockTimeoutError(message)) }
    defer {
        clock.clearTimer(h)
        job.cancel()
    }
    return try await result.value()
}

/// Virtual clock: `advance(ms)` fires every timer due in (now, now + ms] in time order; timers due at the same instant
/// fire in scheduling order; a timer scheduled by a callback fires in the same call when it falls inside the span.
/// While a callback runs, `now()` equals that timer's due time.
@MainActor
public final class VirtualClock: Clock {
    private var mono: Double
    private let monoOrigin: Double
    private let wallStartMs: Double

    private struct Timer {
        let id: Int
        let due: Double
        let seq: Int
        let fn: @MainActor () -> Void
    }

    private var timers: [Int: Timer] = [:]
    private var nextId = 1
    private var seq = 0

    public init(wallStartMs: Double, monoStart: Double = 0) {
        self.wallStartMs = wallStartMs
        self.mono = monoStart
        self.monoOrigin = monoStart
    }

    public func now() -> Double { mono }

    public func wallNow() -> Double { wallStartMs + (mono - monoOrigin) }

    @discardableResult
    public func setTimer(_ delayMs: Double, _ fn: @escaping @MainActor () -> Void) -> Int {
        let id = nextId
        nextId += 1
        let delay = delayMs.isFinite && delayMs > 0 ? delayMs : 0
        timers[id] = Timer(id: id, due: mono + delay, seq: seq, fn: fn)
        seq += 1
        return id
    }

    public func clearTimer(_ handle: Int) { timers[handle] = nil }

    /// Number of pending timers.
    public var pending: Int { timers.count }

    private func nextDue(_ limit: Double) -> Timer? {
        var best: Timer?
        for t in timers.values where t.due <= limit {
            if let b = best {
                if t.due < b.due || (t.due == b.due && t.seq < b.seq) { best = t }
            } else {
                best = t
            }
        }
        return best
    }

    /// Synchronous advance: callbacks run back to back.
    public func advance(_ ms: Double) {
        precondition(ms >= 0, "advance needs a non-negative duration")
        let target = mono + ms
        while let t = nextDue(target) {
            timers[t.id] = nil
            mono = t.due
            t.fn()
        }
        mono = target
    }

    /// Advance that awaits `settle()` after each callback (and once before returning), §S19.2.
    public func advanceAsync(_ ms: Double, settle: @MainActor () async -> Void) async {
        precondition(ms >= 0, "advance needs a non-negative duration")
        let target = mono + ms
        await settle()
        while let t = nextDue(target) {
            timers[t.id] = nil
            mono = t.due
            t.fn()
            await settle()
        }
        mono = target
        await settle()
    }
}

/// Real clock: monotonic time from the system uptime clock; timers fire on the main queue (the player's loop).
@MainActor
public final class RealClock: Clock {
    private let t0 = DispatchTime.now().uptimeNanoseconds
    private var handles: [Int: DispatchWorkItem] = [:]
    private var next = 1

    public init() {}

    public func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds &- t0) / 1e6 }

    public func wallNow() -> Double { (Date().timeIntervalSince1970 * 1000).rounded(.down) }

    @discardableResult
    public func setTimer(_ delayMs: Double, _ fn: @escaping @MainActor () -> Void) -> Int {
        let id = next
        next += 1
        let micros = delayMs.isFinite && delayMs > 0 ? Int(min(delayMs, 1e12) * 1000) : 0
        let box = MainActorBox(fn)
        let item = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.handles.removeValue(forKey: id) != nil else { return }
                box.value()
            }
        }
        handles[id] = item
        DispatchQueue.main.asyncAfter(deadline: .now() + .microseconds(micros), execute: item)
        return id
    }

    public func clearTimer(_ handle: Int) {
        handles.removeValue(forKey: handle)?.cancel()
    }

    /// Cancels every pending timer of this clock.
    public func cancelAll() {
        for (_, item) in handles { item.cancel() }
        handles.removeAll()
    }
}

/// Carries a main-actor closure through a `@Sendable` context that runs on the main thread.
final class MainActorBox<T>: @unchecked Sendable {
    let value: T
    init(_ value: T) { self.value = value }
}

// ---------------------------------------------------------------- the player loop

/// The single thread a player runs on (§S2.3 threading): the main actor. Swift's main actor executes its jobs in order
/// on the main queue, like the JavaScript event loop the reference was written for; `PlayerLoop` adds what the
/// conformance harness needs on top of it.
///
/// - ``launch(_:)`` starts work on a later turn of the loop (Kotlin `launch`, a JavaScript task);
///   ``launchImmediate(_:)`` runs it synchronously until it first suspends (Kotlin `start = UNDISPATCHED`, a
///   JavaScript async call).
/// - ``settle()`` is the analogue of awaiting `setImmediate` in the TypeScript reference: it returns once every job
///   queued so far, and every job those jobs queued, has run (timers that are not yet due excepted). The main queue
///   cannot be inspected, so the loop counts the jobs it queues itself: tasks it launches, and resumptions of the
///   core's own suspension points (``Resumer``: ``Deferred``, ``Clock/sleep(_:)``, the network services). The core
///   suspends only on those, never on other tasks directly, so a zero count means the loop has nothing left to run.
@MainActor
public final class PlayerLoop {
    public static let main = PlayerLoop()

    /// Jobs queued on the main actor by the loop's primitives that have not started yet.
    public private(set) var pending = 0

    public nonisolated init() {}

    func willResume() { pending += 1 }

    func didResume() { pending -= 1 }

    /// Starts `body` on a later turn of the loop.
    @discardableResult
    public func launch(_ body: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        pending += 1
        return Task { @MainActor in
            self.pending -= 1
            await body()
        }
    }

    /// True where ``launchImmediate(_:)`` starts its task synchronously: compilers from Swift 6.2 on OS versions with
    /// `Task.immediate` (every version on Linux and Windows; macOS, iOS, tvOS, watchOS and visionOS 26 and later).
    public nonisolated static var startsImmediately: Bool {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, tvOS 26.0, watchOS 26.0, visionOS 26.0, *) { return true }
        #endif
        return false
    }

    /// Runs `body` now, synchronously until it first suspends (on OS versions without `Task.immediate`, and with
    /// compilers older than Swift 6.2, on the next turn of the loop: the conformance vectors give the same results either
    /// way).
    @discardableResult
    public func launchImmediate(_ body: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, tvOS 26.0, watchOS 26.0, visionOS 26.0, *) {
            return Task.immediate { @MainActor in await body() }
        }
        #endif
        return launch(body)
    }

    /// Runs `fn` on a later turn of the loop (a main-queue job, in order with the actor's own jobs).
    public func post(_ fn: @escaping @MainActor () -> Void) {
        pending += 1
        let box = MainActorBox(fn)
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                PlayerLoop.main.pending -= 1
                box.value()
            }
        }
    }

    /// Lets every job queued so far run first (Kotlin `yield()`; the reference's `await` of a settled promise).
    /// Throws `CancellationError` when the task was cancelled, as Kotlin's `yield()` does.
    ///
    /// `Task.yield()` is not used: it re-enqueues the task through the global executor, so where the task lands among
    /// the main queue's jobs depends on thread timing. Here a main-queue job (queued now, in order) resumes the task.
    public func yield() async throws {
        try await suspend { (r: Resumer<Void>) in
            self.post { r.resume(.success(())) }
        }
    }

    /// ``yield()`` that never throws (and yields even in a cancelled task).
    public func yieldIgnoringCancellation() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            self.post {
                self.pending += 1
                c.resume()
            }
        }
        pending -= 1
    }

    /// Returns once every job queued so far, and every job those jobs queued, has run (timers not yet due excepted).
    public func settle() async {
        var rounds = 0
        repeat {
            await yieldIgnoringCancellation()
            rounds += 1
        } while pending > 0 && rounds < 100_000
    }

    /// Suspends until `body`'s ``Resumer`` is resumed (once). Cancelling the task runs the resumer's cancel handler and
    /// throws `CancellationError`.
    public func suspend<T>(_ body: (Resumer<T>) -> Void) async throws -> T {
        let r = Resumer<T>()
        let result: UncheckedSendable<Result<T, Error>> = await withTaskCancellationHandler {
            await withCheckedContinuation { (c: CheckedContinuation<UncheckedSendable<Result<T, Error>>, Never>) in
                r.attach(c)
                if r.cancelRequested {
                    r.cancel()
                } else {
                    body(r)
                }
            }
        } onCancel: {
            if Thread.isMainThread {
                MainActor.assumeIsolated { r.cancel() }
            } else {
                Task { @MainActor in r.cancel() }
            }
        }
        didResume()
        return try result.value.get()
    }
}

/// A value that crosses a concurrency boundary only on the main actor (the player loop's own continuations).
public final class UncheckedSendable<T>: @unchecked Sendable {
    public let value: T
    public init(_ value: T) { self.value = value }
}

/// Resumes one suspension of ``PlayerLoop/suspend(_:)`` (exactly once; later calls are ignored).
@MainActor
public final class Resumer<T> {
    private var continuation: CheckedContinuation<UncheckedSendable<Result<T, Error>>, Never>?
    private var cancelHandler: (@MainActor () -> Void)?
    private var done = false
    fileprivate var cancelRequested = false

    fileprivate func attach(_ c: CheckedContinuation<UncheckedSendable<Result<T, Error>>, Never>) { continuation = c }

    /// Called when the suspended task is cancelled, before it resumes with `CancellationError`.
    public func onCancel(_ fn: @escaping @MainActor () -> Void) { cancelHandler = fn }

    public var isResumed: Bool { done }

    public func resume(_ result: Result<T, Error>) {
        guard !done, let c = continuation else { return }
        done = true
        continuation = nil
        cancelHandler = nil
        PlayerLoop.main.willResume()
        c.resume(returning: UncheckedSendable(result))
    }

    fileprivate func cancel() {
        guard !done else { return }
        guard continuation != nil else {
            cancelRequested = true
            return
        }
        let h = cancelHandler
        cancelHandler = nil
        h?()
        resume(.failure(CancellationError()))
    }
}

/// A one-shot result that suspended tasks can await (Kotlin `CompletableDeferred`, a JavaScript promise). Awaiting a
/// completed deferred returns at once, without suspending.
@MainActor
public final class Deferred<T> {
    private var result: Result<T, Error>?
    private var waiters: [Resumer<T>] = []

    public init() {}

    public init(value: T) { result = .success(value) }

    public init(error: Error) { result = .failure(error) }

    public var isCompleted: Bool { result != nil }

    /// The outcome, when completed.
    public var outcome: Result<T, Error>? { result }

    @discardableResult
    public func complete(_ value: T) -> Bool { settle(.success(value)) }

    @discardableResult
    public func fail(_ error: Error) -> Bool { settle(.failure(error)) }

    private func settle(_ r: Result<T, Error>) -> Bool {
        guard result == nil else { return false }
        result = r
        let w = waiters
        waiters = []
        for x in w { x.resume(r) }
        return true
    }

    public func value() async throws -> T {
        if let r = result { return try r.get() }
        return try await PlayerLoop.main.suspend { (res: Resumer<T>) in
            self.waiters.append(res)
            res.onCancel { [weak self] in self?.waiters.removeAll { $0 === res } }
        }
    }

    /// Waits for completion, ignoring the outcome (Kotlin `Job.join`).
    public func join() async {
        _ = try? await value()
    }
}
