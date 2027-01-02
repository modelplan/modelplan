// SPDX-License-Identifier: MIT
#import "WindowTestObserver.h"
#import <XCTest/XCTest.h>
#import <unistd.h>

// WindowServer also lists system surfaces, including ones owned by our PID.
// Use it for visibility only. AppKit owns its private window subclasses
// (menus, tooltips, status items). Plain windows and panels can be ours.
static BOOL isApplicationWindow(NSWindow *window) {
    Class type = window.class;
    return type == NSWindow.class || type == NSPanel.class ||
        [NSBundle bundleForClass:type] != [NSBundle bundleForClass:NSWindow.class];
}

static NSSet<NSNumber *> *onScreen(void) {
    if (!NSApp) return [NSSet set];
    NSMutableSet<NSNumber *> *onScreen = [NSMutableSet set];
    CFArrayRef rows = CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
    for (NSDictionary *row in (__bridge NSArray *)rows) {
        if ([row[(__bridge NSString *)kCGWindowOwnerPID] intValue] == getpid()) {
            [onScreen addObject:row[(__bridge NSString *)kCGWindowNumber]];
        }
    }
    if (rows) CFRelease(rows);
    return onScreen;
}

static NSArray<NSWindow *> *applicationWindows(void) {
    return NSApp.windows ?: @[];
}

static BOOL readWindows(NSSet<NSNumber *> *before, NSMutableDictionary<NSNumber *, NSString *> *left,
    NSArray<NSWindow *> *(^windows)(void), NSSet<NSNumber *> *(^screen)(void)) {
    __block BOOL visible = NO;
    void (^read)(void) = ^{
        @autoreleasepool {
            NSArray<NSWindow *> *current = windows();
            NSSet<NSNumber *> *listed = screen();
            // AppKit can release a closed window before its server entry goes.
            // Keep its original description until that number leaves the screen.
            for (NSNumber *number in left.allKeys) {
                if (![listed containsObject:number]) [left removeObjectForKey:number];
            }
            for (NSWindow *window in current) {
                if (!isApplicationWindow(window)) continue;
                NSNumber *number = @(window.windowNumber);
                if ([before containsObject:number]) continue;
                if (window.isVisible || [listed containsObject:number]) {
                    visible |= window.isVisible;
                    left[number] = [NSString stringWithFormat:@"class=%@ level=%ld number=%@",
                        NSStringFromClass(window.class), (long)window.level, number];
                }
            }
        }
    };
    if (NSThread.isMainThread) read();
    else dispatch_sync(dispatch_get_main_queue(), read);
    return visible;
}

NSString *WindowTestObserverFailure(NSString *name, NSSet<NSNumber *> *before,
    NSArray<NSWindow *> *(^windows)(void), NSSet<NSNumber *> *(^screen)(void)) {
    NSMutableDictionary<NSNumber *, NSString *> *left = [NSMutableDictionary dictionary];
    BOOL visible = readWindows(before, left, windows, screen);
    NSString *waited = @"";
    if (!visible && left.count) {
        NSProcessInfo *process = NSProcessInfo.processInfo;
        NSTimeInterval start = process.systemUptime;
        NSTimeInterval elapsed = 0;
        while (elapsed < 2.0 && left.count && !visible) {
            NSTimeInterval interval = MIN(0.010, 2.0 - elapsed);
            if (NSThread.isMainThread) {
                CFRunLoopRunInMode(kCFRunLoopDefaultMode, interval, false);
            } else {
                [NSThread sleepForTimeInterval:interval];
            }
            visible = readWindows(before, left, windows, screen);
            elapsed = process.systemUptime - start;
        }
        waited = [NSString stringWithFormat:@" (waited %.3f s)", elapsed];
    }
    if (!left.count) return nil;
    return [NSString stringWithFormat:@"%@ left windows: %@%@", name,
        [left.allValues componentsJoinedByString:@", "], waited];
}

@interface WindowTestObserver : NSObject <XCTestObservation>
@end

@implementation WindowTestObserver

+ (void)load {
    // The test bundle owns this observer for the life of the process.
    static WindowTestObserver *observer;
    observer = [self new];
    [XCTestObservationCenter.sharedTestObservationCenter addTestObserver:observer];
}

- (void)testCaseWillStart:(XCTestCase *)testCase {
    NSMutableDictionary *initial = [NSMutableDictionary dictionary];
    readWindows([NSSet set], initial, ^{ return applicationWindows(); }, ^{ return onScreen(); });
    NSSet *before = [NSSet setWithArray:initial.allKeys];
    // XCTest runs blocks in reverse registration order. Record while this
    // case is still running, after its own cleanup, even on a thrown error.
    [testCase addTeardownBlock:^{
        NSString *message = WindowTestObserverFailure(testCase.name, before,
            ^{ return applicationWindows(); }, ^{ return onScreen(); });
        if (message) {
            [testCase recordFailureWithDescription:message inFile:@(__FILE__) atLine:__LINE__ expected:YES];
        }
    }];
}

@end
