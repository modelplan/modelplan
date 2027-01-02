// SPDX-License-Identifier: MIT
#import <AppKit/AppKit.h>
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

static NSDictionary<NSNumber *, NSString *> *snapshot(void) {
    if (!NSApp) return @{};

    NSMutableSet<NSNumber *> *onScreen = [NSMutableSet set];
    CFArrayRef rows = CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
    for (NSDictionary *row in (__bridge NSArray *)rows) {
        if ([row[(__bridge NSString *)kCGWindowOwnerPID] intValue] == getpid()) {
            [onScreen addObject:row[(__bridge NSString *)kCGWindowNumber]];
        }
    }
    if (rows) CFRelease(rows);

    NSMutableDictionary<NSNumber *, NSString *> *windows = [NSMutableDictionary dictionary];
    for (NSWindow *window in NSApp.windows) {
        if (!isApplicationWindow(window)) continue;
        NSNumber *number = @(window.windowNumber);
        if (window.isVisible || [onScreen containsObject:number]) {
            windows[number] = [NSString stringWithFormat:@"class=%@ level=%ld number=%@",
                NSStringFromClass(window.class), (long)window.level, number];
        }
    }
    return windows;
}

static NSDictionary<NSNumber *, NSString *> *caseWindows(void) {
    if (NSThread.isMainThread) return snapshot();
    __block NSDictionary *windows;
    dispatch_sync(dispatch_get_main_queue(), ^{
        windows = [snapshot() copy];
    });
#if !__has_feature(objc_arc)
    return [windows autorelease];
#else
    return windows;
#endif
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
    NSDictionary *before = caseWindows();
    // XCTest runs blocks in reverse registration order. Record while this
    // case is still running, after its own cleanup, even on a thrown error.
    [testCase addTeardownBlock:^{
        NSDictionary *after = caseWindows();
        NSMutableArray<NSString *> *left = [NSMutableArray array];
        for (NSNumber *number in after) {
            if (!before[number]) [left addObject:after[number]];
        }
        if (left.count) {
            NSString *message = [NSString stringWithFormat:@"%@ left windows: %@",
                testCase.name, [left componentsJoinedByString:@", "]];
            [testCase recordFailureWithDescription:message inFile:@(__FILE__) atLine:__LINE__ expected:YES];
        }
    }];
}

@end
