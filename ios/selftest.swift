import UIKit
import WebKit

// Only in the simulator test build: runs page code that simtest.sh leaves in Documents/ask.js and writes the answer to Documents/answer.txt.
func listenForTests(_ screen: Screen) {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let ask = docs.appendingPathComponent("ask.js"), answer = docs.appendingPathComponent("answer.txt")
    Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { _ in
        guard let code = try? String(contentsOf: ask, encoding: .utf8) else { return }
        try? FileManager.default.removeItem(at: ask)
        screen.web.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { result in
            let text: String
            switch result {
            case .success(let value): text = "\(value)"
            case .failure(let error): text = "ERROR \((error as NSError).userInfo)"
            }
            try? text.write(to: answer, atomically: true, encoding: .utf8)
        }
    }
}
