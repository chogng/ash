import assert from 'node:assert/strict';
import { setup, teardown, test } from 'mocha';
import { type BrandedService, createServiceIdentifier, createDecorator, type GetLeadingNonServiceArgs, refineServiceDecorator, IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { getSingletonServiceDescriptors, InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore, DisposableTracker, registerDisposableTracker } from '../../../../base/common/lifecycle.js';

class Message implements BrandedService {
	declare readonly _serviceBrand: undefined;
	constructor(readonly value: string) { }
}

let tracker: DisposableTracker;
let tracking: globalThis.Disposable;
setup(() => {
	tracker = new DisposableTracker();
	tracking = registerDisposableTracker(tracker);
});
teardown(() => {
	try {
		tracker.assertNoLeaks();
	} finally {
		tracking[Symbol.dispose]();
	}
});

test('refined service contracts share registration and constructor injection', () => {
	interface IBase extends BrandedService { readonly name: string; }
	interface IExtended extends IBase { readonly enabled: boolean; }
	const IBase = createDecorator<IBase>('test.refined');
	const IExtended = refineServiceDecorator<IBase, IExtended>(IBase);
	class Consumer {
		constructor(@IBase readonly base: IBase, @IExtended readonly extended: IExtended) { }
	}
	using services = new InstantiationService();
	const instance: IExtended = { _serviceBrand: undefined, name: 'shared', enabled: true };
	services.registerInstance(IExtended, instance);
	const consumer = services.createInstance(Consumer);
	assert.deepEqual([consumer.base, consumer.extended], [instance, instance]);
	assert.throws(() => services.registerInstance(IBase, instance), /already registered/);
});

test('service identifiers with the same name share registrations', () => {
	const first = createDecorator<Message>('test.canonical');
	const second = createDecorator<Message>('test.canonical');
	using services = new InstantiationService(new ServiceCollection([first, new Message('shared')]));
	assert.equal(first, second);
	assert.equal(services.get(second).value, 'shared');
});

test('a live service collection resolves descriptors added after scope creation', () => {
	const IValue = createDecorator<Value>('test.live');
	const IMessage = createDecorator<Message>('test.live.message');
	class Value {
		declare readonly _serviceBrand: undefined;
		constructor(@IMessage readonly message: Message) { }
	}
	const collection = new ServiceCollection([IMessage, new Message('ready')]);
	using services = new InstantiationService(collection);
	collection.set(IValue, new SyncDescriptor(Value));
	const first = services.get(IValue);
	assert.equal(first.message.value, 'ready');
	assert.equal(services.get(IValue), first);
});

test('a delayed service binds early event listeners and preserves method receivers', () => {
	const IService = createDecorator<Service>('test.delayed.events');
	let created = 0;
	class Service extends Disposable {
		declare readonly _serviceBrand: undefined;
		private readonly changes = this._register(new Emitter<number>());
		readonly onDidChange = this.changes.event;
		private readonly value = ++created;
		fire(): void { this.changes.fire(this.value); }
	}
	using services = new InstantiationService(new ServiceCollection([IService, new SyncDescriptor(Service, [], true)]));
	const service = services.get(IService);
	const values: number[] = [];
	using removed = service.onDidChange(value => values.push(-value));
	removed.dispose();
	using listener = service.onDidChange(value => values.push(value));
	assert.equal(created, 0);
	const fire = service.fire;
	fire();
	assert.equal(service.fire, fire);
	assert.deepEqual(values, [1]);
	listener.dispose();
	fire();
	assert.deepEqual(values, [1]);
});

test('an unused delayed service is not constructed during scope disposal', () => {
	const IService = createDecorator<Service>('test.delayed.unused');
	let created = 0;
	class Service {
		declare readonly _serviceBrand: undefined;
		constructor() { created++; }
	}
	const services = new InstantiationService(new ServiceCollection([IService, new SyncDescriptor(Service, [], true)]));
	services.get(IService);
	services.dispose();
	assert.equal(created, 0);
});

test('repeated lookup and dependency validation leave resolved delayed proxies unconstructed', () => {
	const IService = createDecorator<Service>('test.delayed.lookup');
	const IConsumer = createDecorator<Consumer>('test.delayed.lookup.consumer');
	let created = 0;
	class Service {
		declare readonly _serviceBrand: undefined;
		constructor() { created++; }
	}
	class Consumer {
		declare readonly _serviceBrand: undefined;
		constructor(@IService readonly service: Service) { }
	}
	using services = new InstantiationService(new ServiceCollection(
		[IService, new SyncDescriptor(Service, [], true)],
		[IConsumer, new SyncDescriptor(Consumer)],
	));
	const service = services.get(IService);
	assert.equal(services.get(IService), service);
	assert.equal(services.get(IConsumer).service, service);
	assert.equal(created, 0);
});

test('delayed cyclic owners stay lazy during repeated lookup and dependency validation', () => {
	const IFirst = createDecorator<First>('test.delayed.cycle.first');
	const ISecond = createDecorator<Second>('test.delayed.cycle.second');
	const constructed: string[] = [];
	class First {
		declare readonly _serviceBrand: undefined;
		constructor(@ISecond readonly second: Second) { constructed.push('first'); }
		read(): Second { return this.second; }
	}
	class Second {
		declare readonly _serviceBrand: undefined;
		constructor(@IFirst readonly first: First) { constructed.push('second'); }
		read(): First { return this.first; }
	}
	class Consumer { constructor(@ISecond readonly second: Second) { } }
	using services = new InstantiationService(new ServiceCollection(
		[IFirst, new SyncDescriptor(First, [], true)],
		[ISecond, new SyncDescriptor(Second, [], true)],
	));
	const first = services.get(IFirst);
	assert.equal(services.get(IFirst), first);
	const consumer = services.createInstance(Consumer);
	assert.deepEqual(constructed, []);
	assert.equal(first.read(), consumer.second);
	assert.deepEqual(constructed, ['first']);
	assert.equal(consumer.second.read(), first);
	assert.deepEqual(constructed, ['first', 'second']);
});

test('delayed descriptor dependencies can retain each other without recursive construction', () => {
	const IFirst = createDecorator<First>('test.delayed.peer.first');
	const ISecond = createDecorator<Second>('test.delayed.peer.second');
	const created: string[] = [];
	class First {
		declare readonly _serviceBrand: undefined;
		readonly value = 'first';
		constructor(@ISecond readonly peer: Second) { created.push('first'); }
	}
	class Second {
		declare readonly _serviceBrand: undefined;
		readonly value = 'second';
		constructor(@IFirst readonly peer: First) { created.push('second'); }
	}
	using services = new InstantiationService(new ServiceCollection(
		[IFirst, new SyncDescriptor(First, [], true)],
		[ISecond, new SyncDescriptor(Second, [], true)],
	));
	const first = services.get(IFirst);
	assert.equal(first.value, 'first');
	assert.deepEqual(created, ['first']);
	assert.equal(first.peer.value, 'second');
	assert.equal(first.peer.peer, first);
	assert.deepEqual(created, ['first', 'second']);
});

test('missing transitive dependencies of delayed services fail before a consumer is constructed', () => {
	const IMissing = createDecorator<BrandedService>('test.delayed.missing');
	const IDependency = createDecorator<Dependency>('test.delayed.dependency');
	const IService = createDecorator<Service>('test.delayed.required');
	let created = 0;
	class Dependency { declare readonly _serviceBrand: undefined; constructor(@IMissing readonly missing: BrandedService) { } }
	class Service { declare readonly _serviceBrand: undefined; constructor(@IDependency readonly dependency: Dependency) { } }
	class Consumer { constructor(@IService service: Service) { created++; } }
	using services = new InstantiationService(new ServiceCollection(
		[IDependency, new SyncDescriptor(Dependency, [], true)],
		[IService, new SyncDescriptor(Service, [], true)],
	));
	assert.throws(() => services.createInstance(Consumer), /Unknown service: test.delayed.missing/);
	assert.equal(created, 0);
});

test('parent services resolve dependencies from their owner when requested by a child', () => {
	const IMessage = createDecorator<Message>('test.scope.message');
	const IService = createDecorator<Service>('test.scope.owner');
	class Service {
		declare readonly _serviceBrand: undefined;
		constructor(@IMessage readonly message: Message) { }
	}
	using parent = new InstantiationService(new ServiceCollection([IMessage, new Message('parent')], [IService, new SyncDescriptor(Service)]));
	using child = parent.createChild(new ServiceCollection([IMessage, new Message('child')]));
	assert.equal(child.get(IService).message.value, 'parent');
	assert.equal(child.get(IService), parent.get(IService));
});

test('parent disposal closes children and releases only services created by their scopes', () => {
	const IService = createDecorator<DisposableValue>('test.scope.disposal');
	const IBorrowed = createDecorator<DisposableValue>('test.scope.borrowed');
	using caller = new DisposableStore();
	using borrowed = new DisposableValue();
	const parent = caller.add(new InstantiationService(new ServiceCollection([IBorrowed, borrowed])));
	const child = parent.createChild(new ServiceCollection([IService, new SyncDescriptor(DisposableValue)]), caller);
	const owned = child.get(IService);
	parent.dispose();
	assert.deepEqual([child.isDisposed, owned.disposed, borrowed.disposed], [true, true, false]);
	assert.throws(() => child.createInstance(DisposableValue), /disposed/);
	caller.dispose();
	borrowed.dispose();
	tracker.assertNoLeaks();
});

test('disposing a child leaves the parent usable and rejects stale accessors', () => {
	const IMessage = createDecorator<Message>('test.child.disposal');
	using parent = new InstantiationService(new ServiceCollection([IMessage, new Message('ready')]));
	const child = parent.createChild();
	child.dispose();
	assert.equal(parent.get(IMessage).value, 'ready');
	assert.throws(() => child.get(IMessage), /disposed/);
});

test('children release their services before late-created parent dependencies', () => {
	const events: string[] = [];
	const IParent = createDecorator<ParentService>('test.scope.disposal.parent');
	const IChild = createDecorator<ChildService>('test.scope.disposal.child');
	class ParentService extends Disposable {
		declare readonly _serviceBrand: undefined;
		protected override disposeCore(): void {
			events.push('parent');
			super.disposeCore();
		}
	}
	class ChildService extends Disposable {
		declare readonly _serviceBrand: undefined;
		constructor(@IParent private readonly parent: ParentService) { super(); }
		protected override disposeCore(): void {
			assert.equal(this.parent.isDisposed, false);
			events.push('child');
			super.disposeCore();
		}
	}
	using parent = new InstantiationService(new ServiceCollection([IParent, new SyncDescriptor(ParentService)]));
	using child = parent.createChild(new ServiceCollection([IChild, new SyncDescriptor(ChildService)]));
	child.get(IChild);
	parent.dispose();
	assert.deepEqual(events, ['child', 'parent']);
});

test('constructor services resolve from the creating scope after explicit arguments', () => {
	const IMessage = createDecorator<Message>('test.constructor.message');
	class Consumer {
		constructor(
			readonly label: string,
			@IMessage readonly message: Message,
			@IInstantiationService readonly services: IInstantiationService,
		) { }
	}
	using parent = new InstantiationService();
	parent.registerInstance(IMessage, new Message('parent'));
	using child = parent.createChild();
	child.registerInstance(IMessage, new Message('child'));
	const args: GetLeadingNonServiceArgs<ConstructorParameters<typeof Consumer>> = ['label'];
	const instance = child.createInstance(Consumer, ...args);
	assert.deepEqual([instance.label, instance.message.value, instance.services], ['label', 'child', child]);
	assert.equal(parent.createInstance(new SyncDescriptor(Consumer, args)).message.value, 'parent');
});

test('constructor service metadata is inherited without changing the base class', () => {
	const IMessage = createDecorator<Message>('test.constructor.inheritance');
	const IOther = createDecorator<Message>('test.constructor.other');
	class Base { constructor(@IMessage readonly message: Message) { } }
	class Inherited extends Base { }
	class Overridden extends Base { constructor(@IOther message: Message) { super(message); } }
	using services = new InstantiationService();
	services.registerInstance(IMessage, new Message('base'));
	services.registerInstance(IOther, new Message('override'));
	assert.deepEqual([
		services.createInstance(Base).message.value,
		services.createInstance(Inherited).message.value,
		services.createInstance(Overridden).message.value,
		services.createInstance(Base).message.value,
	], ['base', 'base', 'override', 'base']);
});

test('missing services and invalid constructor arguments fail before construction', () => {
	const IMessage = createDecorator<BrandedService>('test.constructor.required');
	let created = 0;
	class Consumer {
		constructor(label: string, @IMessage message: BrandedService) { created++; }
	}
	using services = new InstantiationService();
	assert.throws(() => services.createInstance(Consumer, 'label'), /Unknown service: test.constructor.required/);
	const message: BrandedService = { _serviceBrand: undefined };
	services.registerInstance(IMessage, message);
	// @ts-expect-error The explicit argument is required even before injection.
	assert.throws(() => services.createInstance(Consumer), /Invalid constructor arguments/);
	// @ts-expect-error The container owns the service argument.
	assert.throws(() => services.createInstance(Consumer, 'label', message), /Invalid constructor arguments/);
	// @ts-expect-error A descriptor already captures all explicit arguments.
	assert.throws(() => services.createInstance(new SyncDescriptor(Consumer, ['label']), 'extra'), /Invalid constructor arguments/);
	assert.equal(created, 0);
});

test('instantiation resolves descriptor arguments in contract order', () => {
	const IMessage = createServiceIdentifier<Message>('test.message');
	using container = new InstantiationService();
	container.registerInstance(IMessage, new Message('service'));
	class Contribution {
		readonly arguments: readonly string[];
		constructor(first: string, second: string, @IMessage message: Message) {
			this.arguments = [first, second, message.value];
		}
	}
	const descriptor = new SyncDescriptor(Contribution, ['first', 'second']);
	assert.deepEqual(container.createInstance(descriptor).arguments, ['first', 'second', 'service']);
});

test('invocation accessors cannot escape their call', () => {
	const serviceId = createServiceIdentifier<Message>('test.value');
	const container = new InstantiationService();
	container.registerInstance(serviceId, new Message('ready'));
	let escapedAccessor: ServicesAccessor | undefined;

	const result = container.invokeFunction((accessor, suffix) => {
		escapedAccessor = accessor;
		return `${accessor.get(serviceId).value}:${suffix}`;
	}, 'done');

	assert.equal(result, 'ready:done');
	assert.throws(
		() => escapedAccessor?.get(serviceId),
		/only valid during invocation/,
	);
	container.dispose();
});

test('singleton factories are delayed and resolved once', () => {
	const serviceId = createServiceIdentifier<BrandedService & { id: number; }>('test.singleton');
	const container = new InstantiationService();
	let created = 0;
	container.registerSingleton(serviceId, () => ({ _serviceBrand: undefined, id: ++created }));

	assert.equal(created, 0);
	const first = container.get(serviceId);
	const second = container.get(serviceId);
	assert.equal(created, 1);
	assert.strictEqual(first, second);
	container.dispose();
});

test('service registration is explicit and rejects a duplicate in one scope', () => {
	const serviceId = createServiceIdentifier<Message>('test.duplicate');
	const container = new InstantiationService();
	container.registerInstance(serviceId, new Message('first'));

	assert.throws(
		() => container.registerInstance(serviceId, new Message('second')),
		/already registered in this scope/u,
	);
	assert.equal(container.get(serviceId).value, 'first');
	container.dispose();
});

test('eager singleton factories are created when a consumer depends on them', () => {
	const serviceId = createServiceIdentifier<Message>('test.eager');
	const container = new InstantiationService();
	let created = 0;
	container.registerSingleton(serviceId, () => new Message(`value-${++created}`), {
		instantiation: InstantiationType.Eager,
	});

	assert.equal(created, 0);
	assert.equal(container.get(serviceId).value, 'value-1');
	assert.equal(created, 1);
	container.dispose();
});

test('child containers inherit services and override only their scope', () => {
	const serviceId = createServiceIdentifier<Message>('test.scope');
	const parent = new InstantiationService();
	parent.registerInstance(serviceId, new Message('parent'));
	const child = parent.createChild();
	child.registerInstance(serviceId, new Message('child'));

	assert.equal(parent.get(serviceId).value, 'parent');
	assert.equal(child.get(serviceId).value, 'child');
	child.dispose();
	parent.dispose();
});

test('cyclic singleton dependencies report the dependency chain', () => {
	const first = createServiceIdentifier<Message>('test.first');
	const second = createServiceIdentifier<Message>('test.second');
	const container = new InstantiationService();
	container.registerSingleton(first, accessor => accessor.get(second));
	container.registerSingleton(second, accessor => accessor.get(first));

	assert.throws(
		() => container.get(first),
		/Cyclic service dependency: test\.first -> test\.second -> test\.first/u,
	);
	container.dispose();
});

test('container owns disposable singleton instances', () => {
	const serviceId = createServiceIdentifier<DisposableValue>('test.disposable');
	const container = new InstantiationService();
	let value: DisposableValue | undefined;
	container.registerSingleton(serviceId, () => {
		value = new DisposableValue();
		return value;
	});

	container.get(serviceId);
	container.dispose();
	assert.equal(value?.disposed, true);
});

test('ServiceCollection transfers explicit instances into a container', () => {
	const serviceId = createServiceIdentifier<Message>('test.collection');
	const collection = new ServiceCollection([serviceId, new Message('ready')]);
	assert.equal(collection.has(serviceId), true);
	using container = new InstantiationService(collection);
	assert.equal(collection.get(serviceId), container.get(serviceId));
	assert.equal(container.get(serviceId).value, 'ready');
});

test('global singleton descriptors remain explicit until a container adopts them', () => {
	const serviceId = createServiceIdentifier<RegisteredService>('test.global-singleton');
	let created = 0;
	class RegisteredService {
		declare readonly _serviceBrand: undefined;
		readonly created = ++created;
	}
	registerSingleton(serviceId, RegisteredService, InstantiationType.Delayed);
	assert.equal(getSingletonServiceDescriptors().some(([id]) => id === serviceId), true);
	using container = new InstantiationService();
	assert.equal(container.getOptional(serviceId), undefined);
	const descriptor = getSingletonServiceDescriptors().find(([id]) => id === serviceId)![1];
	container.registerCollection(new ServiceCollection([serviceId, descriptor]));
	const service = container.get(serviceId);
	assert.equal(created, 0);
	assert.equal(service.created, 1);
	assert.equal(container.get(serviceId).created, 1);
});

class DisposableValue extends Disposable {
	declare readonly _serviceBrand: undefined;
	disposed = false;

	protected override disposeCore(): void {
		this.disposed = true;
		super.disposeCore();
	}
}
